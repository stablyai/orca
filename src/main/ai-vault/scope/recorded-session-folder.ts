import { constants } from 'node:fs'
import { access, realpath, stat } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { GROK_CHAT_HISTORY_FILE } from '#shared/agent-hook-listener/providers/grok/grok-session-paths'
import type { AiVaultAgent } from '#shared/ai-vault/contracts/ai-vault-types'
import { isPathInsideOrEqual } from '#shared/file-access/cross-platform-path'
import {
  parseWslUncPath,
  toWindowsWslPath,
  toWslExecutionSpace
} from '#shared/file-access/wsl-paths'
import { resolveSessionFilePath } from '../../native-chat/session-file-resolver'
import { parseAgentSessionFileCached } from '../parse-cache/session-scanner-parse-cache'

const LOOKUP_TIMEOUT_MS = 5_000

/** The workspace folder this host's own transcript records for a session; undefined when unknown or gone. */
export async function recordedSessionFolder(
  agent: AiVaultAgent,
  sessionId: string,
  workspacePath: string
): Promise<string | undefined> {
  try {
    const signal = AbortSignal.timeout(LOOKUP_TIMEOUT_MS)
    const found = await resolveSessionFilePath(agent, sessionId, { cwd: workspacePath }, signal)
    if (!found) {
      return undefined
    }
    // Grok 1.x records the folder beside its messages.
    const isGrokHistory = basename(found) === GROK_CHAT_HISTORY_FILE
    const path = isGrokHistory ? join(dirname(found), 'summary.json') : found
    const { mtimeMs, mtime, size } = await stat(path)
    const file = { path, mtimeMs, modifiedAt: mtime.toISOString(), sizeBytes: size }
    const candidate = { agent, file, codexHome: null, limitToStatSize: true }
    const session = await parseAgentSessionFileCached(
      candidate,
      process.platform,
      undefined,
      undefined,
      signal
    )
    if (!session?.cwd || session.sessionId !== sessionId) {
      return undefined
    }
    const folder = toWslExecutionSpace(session.cwd)
    const distro = parseWslUncPath(workspacePath)?.distro
    // A folder that is gone or cannot be entered would stop the agent from starting at all.
    const [root, target] = await Promise.all(
      [workspacePath, distro ? toWindowsWslPath(folder, distro) : folder].map((p) => realpath(p))
    )
    await access(target, constants.X_OK)
    const isFolder = (await stat(target)).isDirectory()
    return isFolder && isPathInsideOrEqual(root, target) ? folder : undefined
  } catch {
    return undefined
  }
}
