import { once } from 'node:events'
import { constants } from 'node:fs'
import { access, realpath, stat } from 'node:fs/promises'
import nodePath, { basename, dirname, join } from 'node:path'
import { GROK_CHAT_HISTORY_FILE } from '#shared/agent-hook-listener/providers/grok/grok-session-paths'
import type { AiVaultAgent } from '#shared/ai-vault/contracts/ai-vault-types'
import {
  parseWslUncPath,
  toWindowsWslPath,
  toWslExecutionSpace
} from '#shared/file-access/wsl-paths'
import { resolveSessionFilePath } from '../../native-chat/session-file-resolver'
import { parseAgentSessionFileCached } from '../parse-cache/session-scanner-parse-cache'

// Long enough to read a 200 MB transcript; a resume that waits longer costs more than starting in the root.
const LOOKUP_TIMEOUT_MS = 2_000

// One at a time: each call that hangs on a dead mount holds one of the process's four file threads.
let lastFolderCheck: Promise<unknown> = Promise.resolve()

/** The workspace subfolder this host's own transcript records for a session; undefined for the root, unknown or gone. */
export async function recordedSessionFolder(
  agent: AiVaultAgent,
  sessionId: string,
  workspacePath: string
): Promise<string | undefined> {
  const signal = AbortSignal.timeout(LOOKUP_TIMEOUT_MS)
  // The signal cannot end a file call that hangs on a dead mount.
  return Promise.race([
    findRecordedFolder(agent, sessionId, workspacePath, signal).catch(() => undefined),
    once(signal, 'abort').then(() => undefined)
  ])
}

async function findRecordedFolder(
  agent: AiVaultAgent,
  sessionId: string,
  workspacePath: string,
  signal: AbortSignal
): Promise<string | undefined> {
  const cwd = await readRecordedCwd(agent, sessionId, workspacePath, signal)
  return cwd ? enterableSubfolder(workspacePath, cwd, signal) : undefined
}

async function readRecordedCwd(
  agent: AiVaultAgent,
  sessionId: string,
  workspacePath: string,
  signal: AbortSignal
): Promise<string | null> {
  const found = await resolveSessionFilePath(agent, sessionId, { cwd: workspacePath }, signal)
  if (!found) {
    return null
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
  return session?.sessionId === sessionId ? session.cwd : null
}

async function enterableSubfolder(
  workspacePath: string,
  cwd: string,
  signal: AbortSignal
): Promise<string | undefined> {
  const wsl = parseWslUncPath(workspacePath)
  const paths = wsl ? nodePath.posix : nodePath
  const recorded = wsl ? toWslExecutionSpace(cwd) : cwd
  if (!paths.isAbsolute(recorded)) {
    return undefined
  }
  const folder = paths.normalize(recorded)
  const root = await realpath(workspacePath)
  // By name first: a folder elsewhere is never touched, as it may be on a dead mount.
  const roots = wsl ? [wsl.linuxPath] : [workspacePath, root]
  const ways = roots.map((dir) => paths.relative(dir, folder))
  const isNamedInside = ways.some(
    (way) => way !== '..' && !way.startsWith(`..${paths.sep}`) && !paths.isAbsolute(way)
  )
  if (!isNamedInside || ways.includes('')) {
    return undefined
  }
  const startFolder = wsl ? toWindowsWslPath(folder, wsl.distro) : folder
  const check = lastFolderCheck.then(async () =>
    !signal.aborted && (await isEnterableInside(root, startFolder)) ? startFolder : undefined
  )
  lastFolderCheck = check.catch(() => undefined)
  return check
}

async function isEnterableInside(root: string, startFolder: string): Promise<boolean> {
  const target = await realpath(startFolder)
  // Exact bytes: names that differ only in Unicode form are different folders on Linux.
  if (!target.startsWith(root.endsWith(nodePath.sep) ? root : `${root}${nodePath.sep}`)) {
    return false
  }
  await access(target, constants.X_OK)
  return (await stat(target)).isDirectory()
}
