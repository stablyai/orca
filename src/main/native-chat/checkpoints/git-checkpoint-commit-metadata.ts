import { runCheckpointGit, type CheckpointGitTarget } from './git-checkpoint-env'
import { isValidLfsFilterName } from './git-checkpoint-lfs-filters'

const CHECKPOINT_MESSAGE_PREFIX = 'orca checkpoint ref='
const CHECKPOINT_LFS_FILTERS_TRAILER = 'Orca-Checkpoint-Lfs-Filters: '
const CHECKPOINT_UNOPENED_FOLDERS_TRAILER = 'Orca-Checkpoint-Unopened-Folders: '
const COMMIT_OID_RE = /^[0-9a-f]{40,64}$/
const CHECK_ATTR_SENTINELS = new Set(['unspecified', 'unset', 'set'])

function isRecordableLfsFilterName(name: string): boolean {
  return isValidLfsFilterName(name) && !CHECK_ATTR_SENTINELS.has(name)
}

/** Format a checkpoint commit message, recording capture-time LFS filters and the folders Git could not open as trailers when present. */
export function formatCheckpointCommitMessage(
  checkpointRef: string,
  lfsFilters: readonly string[] = [],
  unopenedFolders: readonly string[] = []
): string {
  const subject = `${CHECKPOINT_MESSAGE_PREFIX}${checkpointRef}`
  const uniqueFilters = [...new Set(lfsFilters.filter(isRecordableLfsFilterName))].sort((a, b) =>
    a < b ? -1 : a > b ? 1 : 0
  )
  const trailers = [
    ...(uniqueFilters.length > 0
      ? [`${CHECKPOINT_LFS_FILTERS_TRAILER}${JSON.stringify(uniqueFilters)}`]
      : []),
    ...(unopenedFolders.length > 0
      ? [`${CHECKPOINT_UNOPENED_FOLDERS_TRAILER}${JSON.stringify(unopenedFolders)}`]
      : [])
  ]
  return trailers.length > 0 ? `${subject}\n\n${trailers.join('\n')}` : subject
}

/** Extract the raw commit message body from `git cat-file commit` output (skipping headers and multi-line signatures). */
export function extractCommitMessageFromCatFile(rawCommit: string): string {
  const separator = /\r?\n\r?\n/.exec(rawCommit)
  if (!separator) {
    return ''
  }
  return rawCommit.slice(separator.index + separator[0].length)
}

function parseTrailer(commitMessage: string, trailer: string): string[] {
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
    if (line.startsWith(trailer)) {
      rawPayload = line.slice(trailer.length)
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
  return Array.isArray(parsed)
    ? [...new Set(parsed.filter((item) => typeof item === 'string'))]
    : []
}

/** Parse capture-time LFS filter names from an Orca checkpoint commit message, returning `[]` if absent or malformed. */
export function parseCheckpointLfsFilters(commitMessage: string): string[] {
  return parseTrailer(commitMessage, CHECKPOINT_LFS_FILTERS_TRAILER).filter(
    isRecordableLfsFilterName
  )
}

/** Read what `commitOid`'s checkpoint commit message recorded at capture (fails closed on Git errors). */
export async function readCheckpointCommitMetadata(
  target: CheckpointGitTarget,
  commitOid: string | null | undefined
): Promise<{ lfsFilters: string[]; unopenedFolders: string[] }> {
  if (!commitOid || !COMMIT_OID_RE.test(commitOid)) {
    return { lfsFilters: [], unopenedFolders: [] }
  }
  const result = await runCheckpointGit(target, ['cat-file', 'commit', commitOid])
  const message = extractCommitMessageFromCatFile(result.stdout)
  return {
    lfsFilters: parseCheckpointLfsFilters(message),
    unopenedFolders: parseTrailer(message, CHECKPOINT_UNOPENED_FOLDERS_TRAILER)
  }
}
