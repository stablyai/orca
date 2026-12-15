import { lstat, realpath } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join } from 'node:path'
import { ANTIGRAVITY_ACP_HOME } from '../../shared/agent-session/lifecycle/provider-handles/antigravity-session-origin'
import { uncRouteKey } from '../../shared/file-access/wsl-paths'
import { readNodeFileWithinLimit } from '../../shared/file-content/node-bounded-file-reader'
import { readAntigravitySummaryWorkspacesByIds } from '../ai-vault/scanners/antigravity/session-scanner-antigravity-summaries-db-query'
import { isMissingTranscriptPathError } from '../ai-vault/discovery/session-path-absence'
import { parseJsonObject } from '../ai-vault/parsing/session-json-object'

export async function conversationWorkspaces(root: string, ids: string[]) {
  const path = join(root, 'conversation_summaries.db')
  try {
    if ((await lstat(path)).isFile()) {
      return new Map(readAntigravitySummaryWorkspacesByIds(path, ids))
    }
  } catch (error) {
    if (!isMissingTranscriptPathError(error)) {
      return null
    }
  }
  return new Map<string, string>()
}

export async function conversationCwd(
  root: string,
  id: string,
  projects: ReadonlyMap<string, string> | null,
  previous?: string | null
) {
  // Only a failed read can reuse an old workspace. An empty index clears it.
  let cwd = projects === null ? previous : projects.get(id)
  let unavailable = false
  const parent = basename(dirname(root))
  if (
    !cwd ||
    basename(root) === ANTIGRAVITY_ACP_HOME ||
    parent === 'agy-sessions' ||
    parent === 'sessions'
  ) {
    const path = join(root, 'conversations', `${id}.meta`)
    try {
      if ((await lstat(path)).isFile()) {
        const { buffer } = await readNodeFileWithinLimit(path, 65536, { regularFileOnly: true })
        const metadata = parseJsonObject(buffer.toString('utf8'))
        if (typeof metadata?.cwd === 'string' && metadata.cwd.trim()) {
          cwd = metadata.cwd.trim()
        }
      }
    } catch (error) {
      if (!isMissingTranscriptPathError(error)) {
        unavailable = true
        cwd = previous ?? cwd
      }
    }
  }
  if (!cwd || !isAbsolute(cwd) || uncRouteKey(cwd)) {
    return { cwd: null, unavailable }
  }
  return { cwd: await realpath(cwd).catch(() => cwd), unavailable }
}
