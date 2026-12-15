import { runCheckpointGit, type CheckpointGitTarget } from './git-checkpoint-env'
import { isValidLfsFilterName } from './git-checkpoint-lfs-filters'

const CHECKPOINT_MESSAGE_PREFIX = 'orca checkpoint ref='
const CHECKPOINT_LFS_FILTERS_TRAILER = 'Orca-Checkpoint-Lfs-Filters: '
const COMMIT_OID_RE = /^[0-9a-f]{40,64}$/
const CHECK_ATTR_SENTINELS = new Set(['unspecified', 'unset', 'set'])

function isRecordableLfsFilterName(name: string): boolean {
  return isValidLfsFilterName(name) && !CHECK_ATTR_SENTINELS.has(name)
}

/** Format a checkpoint commit message, recording capture-time LFS filters as a trailer when present. */
export function formatCheckpointCommitMessage(
  checkpointRef: string,
  lfsFilters: readonly string[] = []
): string {
  const subject = `${CHECKPOINT_MESSAGE_PREFIX}${checkpointRef}`
  const uniqueFilters = [...new Set(lfsFilters.filter(isRecordableLfsFilterName))].sort((a, b) =>
    a < b ? -1 : a > b ? 1 : 0
  )
  if (uniqueFilters.length === 0) {
    return subject
  }
  return `${subject}\n\n${CHECKPOINT_LFS_FILTERS_TRAILER}${JSON.stringify(uniqueFilters)}`
}

/** Extract the raw commit message body from `git cat-file commit` output (skipping headers and multi-line signatures). */
export function extractCommitMessageFromCatFile(rawCommit: string): string {
  const separator = /\r?\n\r?\n/.exec(rawCommit)
  if (!separator) {
    return ''
  }
  return rawCommit.slice(separator.index + separator[0].length)
}

/** Parse capture-time LFS filter names from an Orca checkpoint commit message, returning `[]` if absent or malformed. */
export function parseCheckpointLfsFilters(commitMessage: string): string[] {
  const lines = commitMessage.split(/\r?\n/)
  if (!lines[0]?.startsWith(CHECKPOINT_MESSAGE_PREFIX)) {
    return []
  }
  let sawBlankLine = false
  let rawPayload: string | null = null
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i]!
    if (!sawBlankLine) {
      if (line === '') {
        sawBlankLine = true
      }
      continue
    }
    if (line.startsWith(CHECKPOINT_LFS_FILTERS_TRAILER)) {
      rawPayload = line.slice(CHECKPOINT_LFS_FILTERS_TRAILER.length)
    }
  }
  if (rawPayload === null) {
    return []
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(rawPayload)
  } catch {
    return []
  }
  if (!Array.isArray(parsed)) {
    return []
  }
  const filters = new Set<string>()
  for (const item of parsed) {
    if (typeof item === 'string' && isRecordableLfsFilterName(item)) {
      filters.add(item)
    }
  }
  return [...filters]
}

/** Read capture-time LFS filter names recorded in `commitOid`'s checkpoint commit message (fails closed on Git errors). */
export async function readCheckpointLfsFilters(
  target: CheckpointGitTarget,
  commitOid: string | null | undefined
): Promise<string[]> {
  if (!commitOid || !COMMIT_OID_RE.test(commitOid)) {
    return []
  }
  const result = await runCheckpointGit(target, ['cat-file', 'commit', commitOid])
  return parseCheckpointLfsFilters(extractCommitMessageFromCatFile(result.stdout))
}
