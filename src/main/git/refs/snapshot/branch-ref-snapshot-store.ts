import type { BaseRefSearchResult } from '../../../../shared/repository/repo-types'
import type { BranchSnapshotIdentity } from './branch-ref-snapshot-identity'
import {
  BranchSnapshotOwners,
  BranchSnapshotIdentityChanged,
  type Owner,
  type Capture,
  type BranchSnapshotSignals
} from './branch-ref-snapshot-owners'
import { BranchSnapshotMetadata } from './branch-ref-snapshot-metadata'
import {
  createBranchRefProjection,
  exactBranchRefArgs,
  exactBranchRefNames,
  isExactBranchRow,
  projectBranchRefs,
  type BranchRef
} from './branch-ref-snapshot-data'
import {
  BRANCH_SNAPSHOT_MAX_BYTES,
  readExactBranchRefs,
  readBranchRefSnapshot,
  readBranchRemoteNames,
  type BranchRefSnapshot
} from './branch-ref-snapshot-read'
import { haveBranchRefsChanged, readBranchRefsStamp } from './branch-refs-stamp'
import { throwIfWslStopTripped } from '../../../wsl/filesystem/wsl-stop-tripwire-scope'
export { BranchSnapshotIdentityChanged } from './branch-ref-snapshot-owners'

/** One physical capture per owner; each caller projects its own page or local list. */
export class BranchRefSnapshotStore {
  private readonly cache: BranchSnapshotOwners
  private readonly metadata: BranchSnapshotMetadata
  constructor(signals: BranchSnapshotSignals) {
    this.cache = new BranchSnapshotOwners(signals)
    this.metadata = new BranchSnapshotMetadata(this.cache)
  }

  /** The owner, without a list that Git has changed outside Orca since. */
  private async currentOwner(identity: BranchSnapshotIdentity): Promise<Owner | null> {
    const owner = this.cache.owner(identity)
    const snapshot = owner?.snapshot
    if (
      owner?.refsStamp &&
      (await haveBranchRefsChanged(owner.refsStamp)) &&
      !owner.disposed &&
      owner.snapshot === snapshot
    ) {
      this.cache.invalidate(owner)
    }
    return owner?.disposed ? this.cache.owner(identity) : owner
  }

  private async capture(
    owner: Owner | null,
    identity: BranchSnapshotIdentity,
    request: string,
    onRef: (ref: BranchRef) => boolean | void,
    page: BaseRefSearchResult[],
    locals: BranchRef[] | null
  ): Promise<Capture> {
    const admitted = owner?.generation
    // A post-fence caller waits for the physical old read, but never consumes that generation.
    if (owner?.flight && owner.flight.generation !== admitted) {
      await owner.flight.promise.catch((error: unknown) => {
        if (error instanceof BranchSnapshotIdentityChanged) {
          throw error
        }
      })
    }
    if (owner?.snapshot) {
      return { snapshot: owner.snapshot, request, page, locals }
    }
    if (owner?.flight) {
      return owner.flight.promise
    }
    const generation = owner?.generation
    const lease = owner ? this.cache.lease(owner, () => owner.generation === generation) : undefined
    const readStartedAt = Date.now()
    const promise = readBranchRefSnapshot(
      identity.cwd,
      identity.git,
      onRef,
      !owner || owner.oversized ? 0 : BRANCH_SNAPSHOT_MAX_BYTES,
      lease
    )
      .then(async (result): Promise<Capture> => {
        const refsStamp =
          result.snapshot &&
          (await readBranchRefsStamp(identity, result.snapshot.refs, readStartedAt))
        await this.cache.validate(identity, owner ?? undefined)
        if (owner && !owner.disposed && owner.generation === generation) {
          owner.snapshot = result.snapshot
          owner.refsStamp = refsStamp
          owner.oversized ||= result.oversized
          if (result.snapshot) {
            owner.snapshotLease = lease
          } else {
            lease?.release()
          }
        } else {
          lease?.release()
        }
        return { snapshot: result.snapshot, request, page, locals }
      })
      .catch((error: unknown) => {
        lease?.release()
        throw error
      })
      .finally(() => {
        if (owner?.flight?.promise === promise) {
          owner.flight = undefined
        }
      })
    if (owner) {
      owner.flight = { generation: generation!, promise }
    }
    return promise
  }

  async localRefs(identity: BranchSnapshotIdentity): Promise<readonly BranchRef[]> {
    const owner = await this.currentOwner(identity)
    const locals: BranchRef[] = []
    const collect = (ref: BranchRef): void => {
      if (ref.refName.startsWith('refs/heads/')) {
        locals.push(ref)
      }
    }
    const capture = await this.capture(owner, identity, 'locals', collect, [], locals)
    if (capture.snapshot && owner?.snapshot === capture.snapshot && owner.localRefs) {
      return owner.localRefs
    }
    let refs = capture.snapshot
      ? sortLocalRefs(capture.snapshot.refs)
      : capture.locals
        ? sortLocalRefs(capture.locals)
        : null
    if (!refs) {
      // A different page initiated an unretainable capture; local output still requires the full population.
      await readBranchRefSnapshot(identity.cwd, identity.git, collect, 0)
      await this.cache.validate(identity)
      refs = sortLocalRefs(locals)
    }
    if (owner && capture.snapshot && owner.snapshot === capture.snapshot) {
      const lease = this.cache.lease(owner)
      if (lease.reserve(64 + refs.length * 8)) {
        owner.localRefs = refs
        owner.localLease = lease
      }
    }
    return refs
  }

  async search(
    identity: BranchSnapshotIdentity,
    query: string,
    limit: number,
    remoteOnly = false
  ): Promise<BaseRefSearchResult[]> {
    const owner = await this.currentOwner(identity)
    const generation = owner?.generation
    const context = owner ? this.metadata.context(owner, identity) : undefined
    const remotes = await (context?.remotes ?? readBranchRemoteNames(identity.cwd, identity.git))
    const request = JSON.stringify([identity.checkoutKey, query, limit, remoteOnly])
    const page: BaseRefSearchResult[] = []
    const project = createBranchRefProjection(remotes, query, remoteOnly)
    const collect = (ref: BranchRef): boolean => {
      if (page.length < limit) {
        const row = project(ref)
        if (row) {
          page.push(row)
        }
      }
      return page.length >= limit
    }
    const capture = await this.capture(owner, identity, request, collect, page, null)
    const readPage = async (): Promise<BaseRefSearchResult[]> => {
      if (capture.snapshot) {
        return projectBranchRefs(capture.snapshot.refs, remotes, query, limit, remoteOnly)
      }
      if (capture.request === request) {
        return capture.page
      }
      await readBranchRefSnapshot(identity.cwd, identity.git, collect, 0)
      await this.cache.validate(identity, owner ?? undefined)
      return page
    }
    const rows = await readPage()
    const name = query.trim()
    let exact = rows.filter((row) => isExactBranchRow(row, name))
    const { snapshot } = capture
    // Only an owner hears about ref changes, and a change mid-search could mix two fetches in one page.
    if (exact.length === 0 && rows.length >= limit && owner) {
      const names = exactBranchRefNames(name, remotes, remoteOnly)
      const refs = await this.exactRefs(identity, names, snapshot)
      const found = refs
        .flatMap((ref) => project(ref) ?? [])
        .filter((row) => isExactBranchRow(row, name))
      if (snapshot) {
        exact = found
      } else if (found.length > 0) {
        await this.cache.validate(identity, owner)
        exact = owner.generation === generation ? found : []
      }
    }
    return exact.length === 0
      ? rows
      : [...exact, ...rows.filter((row) => !isExactBranchRow(row, name))].slice(0, limit)
  }

  private async exactRefs(
    identity: BranchSnapshotIdentity,
    names: ReadonlySet<string>,
    snapshot: BranchRefSnapshot | null
  ): Promise<BranchRef[]> {
    if (names.size === 0) {
      return []
    }
    if (snapshot) {
      return snapshot.refs.filter((ref) => names.has(ref.refName))
    }
    try {
      return await readExactBranchRefs(exactBranchRefArgs(names), identity.cwd, identity.git)
    } catch {
      // The page still stands without this lookup, unless WSL stopped during the read.
      throwIfWslStopTripped()
      return []
    }
  }

  remoteNames(identity: BranchSnapshotIdentity) {
    return this.metadata.remoteNames(identity)
  }
  reset(): void {
    this.cache.reset()
  }
}

function sortLocalRefs(refs: readonly BranchRef[]): BranchRef[] {
  const local = refs
    .filter((ref) => ref.refName.startsWith('refs/heads/'))
    .map((ref) => ({ ref, key: Buffer.from(ref.refName) }))
  local.sort((left, right) => Buffer.compare(left.key, right.key))
  return local.map(({ ref }) => ref)
}
