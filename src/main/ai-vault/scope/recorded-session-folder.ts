import { realpath, stat } from 'node:fs/promises'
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
    const path = await resolveSessionFilePath(agent, sessionId, { cwd: workspacePath }, signal)
    if (!path) {
      return undefined
    }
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
    // Also fails for a folder deleted since, which would stop the agent from starting at all.
    const [root, target] = await Promise.all(
      [workspacePath, distro ? toWindowsWslPath(folder, distro) : folder].map((p) => realpath(p))
    )
    return isPathInsideOrEqual(root, target) ? folder : undefined
  } catch {
    return undefined
  }
}
