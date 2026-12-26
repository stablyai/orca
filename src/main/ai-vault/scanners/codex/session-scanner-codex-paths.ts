import { basename, dirname, join, resolve } from 'node:path'

const CODEX_ARCHIVED_DIR_NAME = 'archived_sessions'

export function codexHomeForSessionsDir(
  sessionsDir: string,
  defaultCodexHomeDir: string
): string | null {
  const codexHome = dirname(sessionsDir)
  return codexHome === defaultCodexHomeDir ? null : codexHome
}

/** Archiving a chat in Codex moves its rollout into a flat `archived_sessions` beside `sessions`. */
export function codexArchivedDirForSessionsDir(sessionsDir: string): string {
  return join(dirname(resolve(sessionsDir)), CODEX_ARCHIVED_DIR_NAME)
}

export function codexHomeForArchivedDir(archivedDir: string): string | null {
  return basename(archivedDir) === CODEX_ARCHIVED_DIR_NAME ? dirname(archivedDir) : null
}

export function uniqueCodexSessionsDirs(paths: readonly string[]): string[] {
  const seen = new Set<string>()
  const unique: string[] = []
  for (const path of paths) {
    const trimmed = path.trim()
    if (!trimmed) {
      continue
    }
    const key = resolve(trimmed)
    if (seen.has(key)) {
      continue
    }
    seen.add(key)
    unique.push(trimmed)
  }
  return unique
}
