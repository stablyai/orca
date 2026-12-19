import {
  parseExecutionHostId,
  toSshExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import type { Store } from '../../loading-store/store'
import {
  appUserDataPath,
  hiddenRetainedSourceTargetIds
} from '../source/catalog/orcad-source-visibility'
import { getOrcadMigrationJournalRevision } from '../cutover-journals/orcad-migration-cutover-journal'
import { getSshTargetsRevision } from '../../leasing-ssh-ptys/ssh-target-state'

/** Batched lookup of frozen/retained SSH target IDs whose session partitions must stay hidden. */
export function hiddenRetainedSourceSessionTargetIdSet(
  store: Pick<Store, 'getSshTargets'>,
  getUserDataPath = appUserDataPath
): ReadonlySet<string> {
  return new Set(
    hiddenRetainedSourceTargetIds(getUserDataPath, store.getSshTargets(), {
      hideJournalLessFenced: true
    })
  )
}

/** A hidden or frozen non-migrating source's session goes with its server: adopting it at startup resurrects closed/dirty tabs (#33539, #42761). */
export function visibleSessionHostIds(
  store: Pick<Store, 'getSshTargets'>,
  hostIds: readonly ExecutionHostId[],
  getUserDataPath = appUserDataPath
): ExecutionHostId[] {
  const hidden = hiddenRetainedSourceSessionTargetIdSet(store, getUserDataPath)
  return hostIds.filter((hostId) => {
    const parsed = parseExecutionHostId(hostId)
    return parsed?.kind !== 'ssh' || !hidden.has(parsed.targetId)
  })
}

export function isHiddenRetainedSourceSessionHostId(
  store: Partial<Pick<Store, 'getSshTarget' | 'getSshTargets'>>,
  hostId: string | null | undefined,
  getUserDataPath = appUserDataPath
): boolean {
  const parsed = parseExecutionHostId(hostId)
  if (parsed?.kind !== 'ssh') {
    return false
  }
  const target = store.getSshTarget
    ? store.getSshTarget(parsed.targetId)
    : store.getSshTargets?.().find((candidate) => candidate.id === parsed.targetId)
  if (!target) {
    return false
  }
  return (
    hiddenRetainedSourceTargetIds(getUserDataPath, [target], {
      hideJournalLessFenced: true
    }).length > 0
  )
}

type SshTargetStore = Partial<Pick<Store, 'getSshTargets'>>

/** Revision-cached retained-source ssh: host exclusion set, avoiding repeated journal scans in hot layout paths (#71865). */
export class RetainedSourcePartitionExclusionCache {
  private cache: {
    store: SshTargetStore
    journalRevision: number
    sshTargetsRevision: number
    hidden: ReadonlySet<string>
  } | null = null

  private hiddenFor(store: SshTargetStore): ReadonlySet<string> {
    const journalRevision = getOrcadMigrationJournalRevision()
    const sshTargetsRevision = getSshTargetsRevision()
    const cached = this.cache
    if (
      cached &&
      cached.store === store &&
      cached.journalRevision === journalRevision &&
      cached.sshTargetsRevision === sshTargetsRevision
    ) {
      return cached.hidden
    }
    const hidden: ReadonlySet<string> = store.getSshTargets
      ? hiddenRetainedSourceSessionTargetIdSet({
          getSshTargets: () => store.getSshTargets?.() ?? []
        })
      : new Set()
    this.cache = { store, journalRevision, sshTargetsRevision, hidden }
    return hidden
  }

  isExcluded(store: SshTargetStore | null, hostId: string): boolean {
    const parsed = parseExecutionHostId(hostId)
    return parsed?.kind === 'ssh' && store !== null && this.hiddenFor(store).has(parsed.targetId)
  }

  refresh(store: SshTargetStore | null, invalidate: (hostId: ExecutionHostId) => void): void {
    const previous = this.cache?.hidden ?? new Set<string>()
    this.cache = null
    const next = store ? this.hiddenFor(store) : new Set<string>()
    for (const targetId of new Set([...previous, ...next])) {
      if (previous.has(targetId) !== next.has(targetId)) {
        invalidate(toSshExecutionHostId(targetId))
      }
    }
  }
}
