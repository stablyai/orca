import { stat } from 'node:fs/promises'
import {
  readSidecarSnapshot,
  sidecarSnapshotFile,
  withSidecarSnapshotQueue,
  writeSidecarSnapshotText
} from '../../filesystem/sidecar-snapshot-file'
import type { HostedReviewProvider } from '../../../shared/source-control/hosted-review/hosted-review-contracts'
import type { WorkspaceCleanupMergeEvidence } from '../../../shared/workspace-cleanup/workspace-cleanup'
import type { WorktreeAtRiskLocalFiles } from '../../../shared/worktree/removal/at-risk-local-files'
import type {
  WorkspaceCleanupGitEvidenceHalves,
  WorkspaceCleanupLocalGitEvidence,
  WorkspaceCleanupRefGitEvidence
} from './workspace-cleanup-git-evidence'
import type { WorkspaceCleanupEvidenceKeys } from './workspace-cleanup-git-evidence-keys'

const SNAPSHOT_FILE_NAME = 'orca-workspace-cleanup-git-evidence.json'
// Bump when the evidence fields or what they mean change, so an upgraded app reads every row fresh.
const SNAPSHOT_VERSION = 1
const MAX_GIT_EVIDENCE_ENTRIES = 20_000
// Far above MAX_GIT_EVIDENCE_ENTRIES compact rows; a bigger file is not ours to parse on the main thread.
const MAX_SNAPSHOT_BYTES = 32 * 1024 * 1024

/** One kept row's evidence, the keys it was read under and when its ref half was read. */
export type WorkspaceCleanupGitEvidenceEntry = WorkspaceCleanupGitEvidenceHalves & {
  keys: WorkspaceCleanupEvidenceKeys
  landed: boolean
  /** The unpushed answer came from `rev-list --not --remotes`, so any remote ref can change it. */
  readRemotes: boolean
  refsCheckedAt: number
}

type Fields = Record<string, unknown>

function isFields(value: unknown): value is Fields {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0
}

function isCountOrNull(value: unknown): value is number | null {
  return value === null || isCount(value)
}

function isTime(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function parseAtRisk(value: unknown): WorktreeAtRiskLocalFiles | null {
  if (
    !isFields(value) ||
    !isCount(value.count) ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.samplePaths) ||
    !value.samplePaths.every((sample) => typeof sample === 'string')
  ) {
    return null
  }
  return { count: value.count, samplePaths: value.samplePaths, complete: value.complete }
}

function parseLocal(value: unknown): WorkspaceCleanupLocalGitEvidence | null {
  if (
    !isFields(value) ||
    typeof value.clean !== 'boolean' ||
    !isCountOrNull(value.upstreamAhead) ||
    !isCountOrNull(value.upstreamBehind) ||
    !isTime(value.checkedAt) ||
    !isCountOrNull(value.dirtyFileCount)
  ) {
    return null
  }
  const atRiskLocalFiles = parseAtRisk(value.atRiskLocalFiles)
  return atRiskLocalFiles
    ? {
        clean: value.clean,
        upstreamAhead: value.upstreamAhead,
        upstreamBehind: value.upstreamBehind,
        checkedAt: value.checkedAt,
        dirtyFileCount: value.dirtyFileCount,
        atRiskLocalFiles
      }
    : null
}

const REVIEW_PROVIDERS = [
  'github',
  'gitlab',
  'bitbucket',
  'azure-devops',
  'gitea'
] as const satisfies readonly Exclude<HostedReviewProvider, 'unsupported'>[]

function parseReview(
  value: unknown
): { number: number; provider: (typeof REVIEW_PROVIDERS)[number] } | null {
  if (!isFields(value) || !isCount(value.number)) {
    return null
  }
  const provider = REVIEW_PROVIDERS.find((known) => known === value.provider)
  return provider ? { number: value.number, provider } : null
}

function parseMergedReview(
  value: unknown
): NonNullable<WorkspaceCleanupMergeEvidence['mergedReview']> | null {
  const review = parseReview(value)
  return review && isFields(value) && typeof value.containsHead === 'boolean'
    ? { ...review, containsHead: value.containsHead }
    : null
}

/** Undefined is valid (no merge evidence); null means malformed. */
function parseMerge(value: unknown): WorkspaceCleanupMergeEvidence | undefined | null {
  if (value === undefined) {
    return undefined
  }
  if (
    !isFields(value) ||
    typeof value.headInDefaultBranch !== 'boolean' ||
    !isCount(value.aheadOfDefault) ||
    (value.headInCoordinatorBranch !== undefined &&
      typeof value.headInCoordinatorBranch !== 'boolean')
  ) {
    return null
  }
  const merged =
    value.mergedReview === undefined ? undefined : parseMergedReview(value.mergedReview)
  const closed = value.closedReview === undefined ? undefined : parseReview(value.closedReview)
  if (merged === null || closed === null) {
    return null
  }
  return {
    headInDefaultBranch: value.headInDefaultBranch,
    aheadOfDefault: value.aheadOfDefault,
    ...(typeof value.headInCoordinatorBranch === 'boolean'
      ? { headInCoordinatorBranch: value.headInCoordinatorBranch }
      : {}),
    ...(merged ? { mergedReview: merged } : {}),
    ...(closed ? { closedReview: closed } : {})
  }
}

function parseRefs(value: unknown): WorkspaceCleanupRefGitEvidence | null {
  if (!isFields(value)) {
    return null
  }
  const unpushed = value.unpushed
  if (unpushed !== null && unpushed !== 'unpushed-commits' && unpushed !== 'unknown-base') {
    return null
  }
  const merge = parseMerge(value.merge)
  return merge === null ? null : { ...(merge ? { merge } : {}), unpushed }
}

function parseKeys(value: unknown): WorkspaceCleanupEvidenceKeys | null {
  return isFields(value) &&
    typeof value.local === 'string' &&
    typeof value.review === 'string' &&
    typeof value.drift === 'string' &&
    typeof value.remotes === 'string'
    ? { local: value.local, review: value.review, drift: value.drift, remotes: value.remotes }
    : null
}

function parseEntry(value: unknown): WorkspaceCleanupGitEvidenceEntry | null {
  if (
    !isFields(value) ||
    typeof value.landed !== 'boolean' ||
    typeof value.readRemotes !== 'boolean' ||
    !isTime(value.refsCheckedAt)
  ) {
    return null
  }
  const keys = parseKeys(value.keys)
  const local = parseLocal(value.local)
  const refs = parseRefs(value.refs)
  return keys && local && refs
    ? {
        keys,
        landed: value.landed,
        readRemotes: value.readRemotes,
        refsCheckedAt: value.refsCheckedAt,
        local,
        refs
      }
    : null
}

function parseSnapshot(parsed: unknown): Map<string, WorkspaceCleanupGitEvidenceEntry> {
  const entries = new Map<string, WorkspaceCleanupGitEvidenceEntry>()
  if (!isFields(parsed) || parsed.version !== SNAPSHOT_VERSION || !Array.isArray(parsed.entries)) {
    return entries
  }
  for (const pair of parsed.entries.slice(0, MAX_GIT_EVIDENCE_ENTRIES)) {
    if (!Array.isArray(pair) || typeof pair[0] !== 'string') {
      continue
    }
    // A malformed row is dropped, which only means reading that workspace fresh.
    const entry = parseEntry(pair[1])
    if (entry) {
      entries.set(pair[0], entry)
    }
  }
  return entries
}

/** The last pass's kept rows; a missing, oversized, corrupt or older-version file is empty. */
export async function readWorkspaceCleanupGitEvidenceSnapshot(
  directory: string
): Promise<Map<string, WorkspaceCleanupGitEvidenceEntry>> {
  const file = sidecarSnapshotFile(directory, SNAPSHOT_FILE_NAME)
  return withSidecarSnapshotQueue(file, async () => {
    try {
      if ((await stat(file)).size > MAX_SNAPSHOT_BYTES) {
        return new Map()
      }
    } catch {
      return new Map()
    }
    return parseSnapshot(await readSidecarSnapshot(file))
  })
}

const pendingSaves = new Map<string, ReadonlyMap<string, WorkspaceCleanupGitEvidenceEntry>>()

/** A save still queued behind a stalled read or write is replaced, not stacked: at most one map waits. */
export async function writeWorkspaceCleanupGitEvidenceSnapshot(
  directory: string,
  entries: ReadonlyMap<string, WorkspaceCleanupGitEvidenceEntry>
): Promise<void> {
  const file = sidecarSnapshotFile(directory, SNAPSHOT_FILE_NAME)
  const queued = pendingSaves.has(file)
  pendingSaves.set(file, entries)
  if (queued) {
    return
  }
  await withSidecarSnapshotQueue(file, async () => {
    const latest = pendingSaves.get(file)
    pendingSaves.delete(file)
    if (latest) {
      await writeSidecarSnapshotText(file, serializeSnapshot(latest))
    }
  })
}

/** Stays under the reader's byte cap: sample paths are unbounded, and an oversized file restores nothing. */
function serializeSnapshot(entries: ReadonlyMap<string, WorkspaceCleanupGitEvidenceEntry>): string {
  const head = `{"version":${SNAPSHOT_VERSION},"entries":[`
  const rows: string[] = []
  let bytes = Buffer.byteLength(head) + 2
  for (const pair of entries) {
    if (rows.length === MAX_GIT_EVIDENCE_ENTRIES) {
      break
    }
    const row = JSON.stringify(pair)
    const rowBytes = Buffer.byteLength(row) + 1
    // A skipped row is only read fresh next time.
    if (bytes + rowBytes <= MAX_SNAPSHOT_BYTES) {
      bytes += rowBytes
      rows.push(row)
    }
  }
  return `${head}${rows.join(',')}]}`
}
