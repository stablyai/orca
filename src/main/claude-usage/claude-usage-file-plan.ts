import type { ClaudeUsagePersistedFile, ClaudeUsageParseResumeState } from './types'
import { getClaudeUsageProcessedFileStat } from './transcript-record-parser'
import { CLAUDE_USAGE_PROJECTION_VERSION } from './transcript-usage-projection'

export type ClaudeUsageFilePlan = {
  previous: ClaudeUsagePersistedFile | undefined
  reusable: boolean
  resume: ClaudeUsageParseResumeState | null
  /** Bytes a changed file's read covers: its unread suffix when resumed. */
  readBytes: number
}

export async function planClaudeUsageFile(
  filePath: string,
  previous: ClaudeUsagePersistedFile | undefined,
  resumable: ReadonlySet<ClaudeUsagePersistedFile>,
  reuseProjections: boolean
): Promise<ClaudeUsageFilePlan> {
  const fileInfo = await getClaudeUsageProcessedFileStat(filePath)
  const validProjection =
    previous &&
    Array.isArray(previous.sessions) &&
    Array.isArray(previous.dailyAggregates) &&
    Array.isArray(previous.ownedDedupeKeys) &&
    typeof previous.hasDeferredClaims === 'boolean' &&
    previous.projectionVersion === CLAUDE_USAGE_PROJECTION_VERSION
  const previousId = previous?.physicalFileId ?? previous?.parseResumeState?.physicalFileId
  const reusable = Boolean(
    reuseProjections &&
    validProjection &&
    previous.physicalFileId !== undefined &&
    typeof previous.ctimeMs === 'number' &&
    previous.mtimeMs === fileInfo.mtimeMs &&
    previous.size === fileInfo.size &&
    (previous.ctimeMs === undefined || previous.ctimeMs === fileInfo.ctimeMs) &&
    (!previousId || !fileInfo.physicalFileId || previousId === fileInfo.physicalFileId)
  )
  const resume =
    reuseProjections &&
    !reusable &&
    validProjection &&
    fileInfo.size > previous.size &&
    resumable.has(previous)
      ? previous.parseResumeState
      : null
  const resumeState = resume && previous?.parseResumeState ? previous.parseResumeState : null
  return {
    previous,
    reusable,
    resume: resumeState,
    readBytes: reusable ? 0 : fileInfo.size - (resumeState?.parsedBytes ?? 0)
  }
}
