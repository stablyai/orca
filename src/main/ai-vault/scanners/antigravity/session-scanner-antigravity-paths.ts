import { dirname, join } from 'node:path'

export const ANTIGRAVITY_TRANSCRIPT_FILE = 'transcript.jsonl'
export const ANTIGRAVITY_FULL_TRANSCRIPT_FILE = 'transcript_full.jsonl'
const ANTIGRAVITY_SYSTEM_DIR = '.system_generated'
const ANTIGRAVITY_LOGS_DIR = 'logs'
const ANTIGRAVITY_CHUNKS_DIR = 'chunks'
export const ANTIGRAVITY_CHUNK_KINDS = ['transcript_full', 'transcript'] as const

export function isAntigravityChunkFileName(name: string): boolean {
  const lower = name.toLowerCase()
  return lower.endsWith('.jsonl') && lower.length > '.jsonl'.length
}

const chunkNameCollator = new Intl.Collator('en', { numeric: true })

/** Natural order, so `chunk_10` follows `chunk_2` even without zero padding. */
export function compareAntigravityChunkFileNames(left: string, right: string): number {
  return chunkNameCollator.compare(left, right) || (left < right ? -1 : left > right ? 1 : 0)
}

export function isAntigravityChunkTranscriptPath(filePath: string): boolean {
  const segments = pathSegments(filePath)
  const last = segments.length - 1
  return (
    last >= 5 &&
    isAntigravityChunkFileName(segments[last] ?? '') &&
    (segments[last - 1] === 'transcript' || segments[last - 1] === 'transcript_full') &&
    segments[last - 2] === ANTIGRAVITY_CHUNKS_DIR &&
    segments[last - 3] === ANTIGRAVITY_LOGS_DIR &&
    segments[last - 4] === ANTIGRAVITY_SYSTEM_DIR &&
    Boolean(segments[last - 5])
  )
}

export function antigravityConversationIdFromTranscriptPath(filePath: string): string | null {
  const segments = pathSegments(filePath)
  const last = segments.length - 1
  if (
    [ANTIGRAVITY_TRANSCRIPT_FILE, ANTIGRAVITY_FULL_TRANSCRIPT_FILE].includes(
      segments[last] ?? ''
    ) &&
    segments[last - 1] === ANTIGRAVITY_LOGS_DIR &&
    segments[last - 2] === ANTIGRAVITY_SYSTEM_DIR
  ) {
    return segments[last - 3] ?? null
  }
  if (isAntigravityChunkTranscriptPath(filePath)) {
    return segments[last - 5] ?? null
  }
  return null
}

export function isAntigravityTranscriptPath(filePath: string): boolean {
  return antigravityConversationIdFromTranscriptPath(filePath) !== null
}

export function isAntigravityFullTranscriptPath(filePath: string): boolean {
  const segments = pathSegments(filePath)
  const last = segments.length - 1
  if (isAntigravityChunkTranscriptPath(filePath)) {
    return segments[last - 1] === 'transcript_full'
  }
  return segments[last] === ANTIGRAVITY_FULL_TRANSCRIPT_FILE
}

export function antigravityConversationDirFromTranscriptPath(filePath: string): string | null {
  if (!isAntigravityTranscriptPath(filePath)) {
    return null
  }
  const stripped = filePath.replace(
    /[\\/]\.system_generated[\\/]logs(?:[\\/]chunks[\\/](?:transcript_full|transcript))?[\\/][^\\/]+$/,
    ''
  )
  return stripped !== filePath ? stripped : null
}

export function antigravityLogsDirFromTranscriptPath(filePath: string): string | null {
  if (!isAntigravityTranscriptPath(filePath)) {
    return null
  }
  const segments = pathSegments(filePath)
  const drop = isAntigravityChunkTranscriptPath(filePath) ? 3 : 1
  return segments.slice(0, -drop).join('/')
}

export function antigravitySiblingTranscriptPath(filePath: string): string | null {
  if (!isAntigravityTranscriptPath(filePath)) {
    return null
  }
  if (isAntigravityChunkTranscriptPath(filePath)) {
    return filePath.replace(
      /([\\/])chunks([\\/])(transcript_full|transcript)([\\/][^\\/]+)$/,
      (_, sep1: string, sep2: string, kind: string, file: string) =>
        `${sep1}chunks${sep2}${kind === 'transcript_full' ? 'transcript' : 'transcript_full'}${file}`
    )
  }
  return filePath.replace(/(?:transcript_full|transcript)\.jsonl$/, (name) =>
    name === ANTIGRAVITY_FULL_TRANSCRIPT_FILE
      ? ANTIGRAVITY_TRANSCRIPT_FILE
      : ANTIGRAVITY_FULL_TRANSCRIPT_FILE
  )
}

export function shouldDescendAntigravityBrainDirectory(name: string, depth: number): boolean {
  // Follow only the transcript chain; brain entries also contain large artifact trees.
  if (depth === 0) {
    return true
  }
  if (depth === 1) {
    return name === ANTIGRAVITY_SYSTEM_DIR
  }
  if (depth === 2) {
    return name === ANTIGRAVITY_LOGS_DIR
  }
  if (depth === 3) {
    return name === ANTIGRAVITY_CHUNKS_DIR
  }
  return depth === 4 && (name === 'transcript' || name === 'transcript_full')
}

/** Walk only through `logs/`; `chunks/` is inspected only when monolithic files are absent. */
export function shouldDescendAntigravityLogsDirectory(name: string, depth: number): boolean {
  return depth <= 2 && shouldDescendAntigravityBrainDirectory(name, depth)
}

export function antigravityHistoryPathForBrainDir(brainDir: string): string {
  return join(dirname(brainDir), 'history.jsonl')
}

/** `<home>/conversations/<id>.meta`, where the ACP server records the session's cwd. */
export function antigravityAcpSessionMetadataPath(historyPath: string, sessionId: string): string {
  return join(dirname(historyPath), 'conversations', `${sessionId}.meta`)
}

/** `<home>/cache/conversation_metadata.json` beside `brain/<id>/...`, where agy stores session titles. */
export function antigravityMetadataCachePathFromTranscriptPath(filePath: string): string | null {
  return antigravityHomeFilePathFromTranscriptPath(filePath, 'cache', 'conversation_metadata.json')
}

/** `<home>/conversation_summaries.db`, where `agy`'s /resume rename writes the picker title. */
export function antigravitySummariesDbPathFromTranscriptPath(filePath: string): string | null {
  return antigravityHomeFilePathFromTranscriptPath(filePath, 'conversation_summaries.db')
}

function antigravityHomeFilePathFromTranscriptPath(
  filePath: string,
  ...segments: string[]
): string | null {
  const conversationDir = antigravityConversationDirFromTranscriptPath(filePath)
  if (!conversationDir) {
    return null
  }
  // Reuse the separator beside `brain`: a POSIX directory name may itself contain a backslash.
  const match = /^(.*)([\\/])brain[\\/][^\\/]+$/.exec(conversationDir)
  if (!match?.[1]) {
    return null
  }
  const separator = match[2]
  return [match[1], ...segments].join(separator)
}

function pathSegments(filePath: string): string[] {
  return filePath.split(/[\\/]+/).filter(Boolean)
}
