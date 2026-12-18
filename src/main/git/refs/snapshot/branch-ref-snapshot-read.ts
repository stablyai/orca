import { isDeepStrictEqual } from 'node:util'
import type { BaseRefSearchResult } from '../../../../shared/repository/repo-types'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import { gitStreamStdout } from '../../command-runner/git-stream-stdout'
import {
  readSignedCachedRemoteNames,
  rememberSignedRemoteNames
} from '../../remotes/remote-name-listing'
import {
  snapshotCommandOptions,
  type BranchSnapshotGitOptions
} from './branch-ref-snapshot-identity'
import {
  BRANCH_REF_SNAPSHOT_ARGS,
  parseBranchRef,
  type BranchRef
} from './branch-ref-snapshot-data'

export const BRANCH_SNAPSHOT_MAX_BYTES = 64 * 1024 * 1024

export type BranchRefSnapshot = {
  refs: readonly BranchRef[]
}

export type BranchSearchPage = {
  page: BaseRefSearchResult[]
  project: (ref: BranchRef) => BaseRefSearchResult | null
  limit: number
}

export type BranchCaptureEvidence = BranchRefSnapshot | BranchSearchPage | string[]

export type BranchSnapshotRetention = {
  reserve(bytes: number): boolean
  release(): void
}

export async function readBranchRefSnapshot(
  path: string,
  git: BranchSnapshotGitOptions,
  onRef: (ref: BranchRef) => boolean | void,
  maxRetainedBytes = BRANCH_SNAPSHOT_MAX_BYTES,
  retention?: BranchSnapshotRetention
): Promise<{ snapshot: BranchRefSnapshot | null; oversized: boolean }> {
  let refs: BranchRef[] | null = []
  let estimatedBytes = 256
  let oversized = false
  if (retention && !retention.reserve(estimatedBytes)) {
    refs = null
  }
  await readRefLines(BRANCH_REF_SNAPSHOT_ARGS, path, git, (line) => {
    const ref = parseBranchRef(line)
    if (!ref) {
      return
    }
    const pageComplete = onRef(ref)
    if (refs) {
      const bytes =
        192 +
        2 *
          (ref.refName.length +
            ref.oid.length +
            ref.symref.length +
            ref.label.length +
            ref.searchName.length)
      estimatedBytes += bytes
      if (estimatedBytes > maxRetainedBytes || (retention && !retention.reserve(bytes))) {
        oversized = estimatedBytes > maxRetainedBytes && maxRetainedBytes > 0
        refs = null
        retention?.release()
      } else {
        refs.push(ref)
      }
    }
    return !refs && pageComplete === true
  }).catch((error: unknown) => {
    retention?.release()
    throw error
  })
  return { snapshot: refs ? { refs } : null, oversized }
}

export async function readBranchRemoteNames(
  path: string,
  git: BranchSnapshotGitOptions
): Promise<string[]> {
  const listingOptions = {
    ...(git?.wslDistro ? { wslDistro: git.wslDistro } : {}),
    ...(git?.admissionTier ? { admissionTier: git.admissionTier } : {})
  }
  // Member results are cached by the snapshot owner only after it validates the checkout.
  const listing = git.requireCheckoutRoot
    ? null
    : await readSignedCachedRemoteNames(path, listingOptions)
  if (listing?.remotes) {
    return listing.remotes
  }
  const { stdout } = await gitExecFileAsync(['remote'], {
    ...snapshotCommandOptions(path, git),
    maxBuffer: 1024 * 1024
  })
  const remotes = stdout
    .split(/\r?\n/)
    .map((name) => name.trim())
    .filter(Boolean)
  if (listing) {
    await rememberSignedRemoteNames(path, remotes, listing.configSignature, listingOptions)
  }
  return remotes
}

// Confirm an ambiguous capture without retaining a second population of refs.
export async function matchesBranchCapture(
  path: string,
  git: BranchSnapshotGitOptions,
  captured: BranchCaptureEvidence
): Promise<boolean> {
  if (Array.isArray(captured)) {
    return isDeepStrictEqual(captured, await readBranchRemoteNames(path, git))
  }
  const rows = 'refs' in captured ? captured.refs : captured.page
  const page = 'page' in captured ? captured : null
  let index = 0
  let matches = true
  await readBranchRefSnapshot(
    path,
    git,
    (ref) => {
      const row = page ? page.project(ref) : ref
      if (row) {
        matches &&= isDeepStrictEqual(row, rows[index++])
      }
      return !matches || (page !== null && index >= page.limit)
    },
    0
  )
  return matches && index === rows.length
}

async function readRefLines(
  args: string[],
  path: string,
  git: BranchSnapshotGitOptions,
  onLine: (line: string) => boolean | void
): Promise<void> {
  let carry = ''
  await gitStreamStdout(args, {
    ...snapshotCommandOptions(path, git),
    // The parser retains a bounded line/page when a population cannot be retained.
    maxBuffer: Number.MAX_SAFE_INTEGER,
    maxStderrBuffer: 64 * 1024,
    onStdout: (chunk) => {
      const lines = (carry + chunk).split('\n')
      carry = lines.pop() ?? ''
      if (carry.length > 64 * 1024) {
        throw new Error('Git returned an oversized branch ref record')
      }
      for (const line of lines) {
        if (onLine(line) === true) {
          carry = ''
          return true
        }
      }
      return false
    }
  })
  if (carry) {
    onLine(carry)
  }
}
