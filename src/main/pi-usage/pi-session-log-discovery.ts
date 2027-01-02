import { readdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'
import { normalizeAgentSessionsDir } from '../ai-vault/discovery/agent-session-directories'
import { isFileMissing } from '#shared/errors/errno-code'

const SESSION_LOG = '.jsonl'
// A log's name is `<timestamp>_<session id>.jsonl`; the bucket folder names the cwd.
const SESSION_ID_IN_NAME = /_([^_]+)$/

export type PiSessionLogRef = {
  path: string
  sessionId: string
}

/** `PI_CODING_AGENT_DIR` may name the agent dir, its sessions dir, or a home; resolve like Pi history. */
export function resolvePiSessionsDir(
  env: NodeJS.ProcessEnv = process.env,
  homeDir: string = homedir()
): string {
  return normalizeAgentSessionsDir(
    env.PI_CODING_AGENT_DIR?.trim() || join(homeDir, '.pi', 'agent', 'sessions'),
    '.pi',
    homeDir
  )
}

function sessionIdForLog(path: string): string {
  const name = basename(path, SESSION_LOG)
  return SESSION_ID_IN_NAME.exec(name)?.[1] ?? name
}

async function listSubdirectories(dirPath: string): Promise<string[]> {
  try {
    const entries = await readdir(dirPath, { withFileTypes: true })
    return entries
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort((left, right) => left.localeCompare(right))
  } catch (error) {
    // A missing root means Pi never ran here; other unreadable roots must surface scan errors.
    if (isFileMissing(error)) {
      return []
    }
    throw error
  }
}

async function listJsonlFiles(dirPath: string): Promise<string[]> {
  try {
    const entries = await readdir(dirPath, { withFileTypes: true })
    return entries
      .filter((entry) => entry.isFile() && entry.name.endsWith(SESSION_LOG))
      .map((entry) => join(dirPath, entry.name))
      .sort((left, right) => left.localeCompare(right))
  } catch (error) {
    if (isFileMissing(error)) {
      return []
    }
    throw error
  }
}

/** Sorted paths make duplicate ownership deterministic across forks. */
export async function listPiSessionLogFiles(
  sessionsDir: string = resolvePiSessionsDir()
): Promise<PiSessionLogRef[]> {
  const logs: PiSessionLogRef[] = []
  // Newer Pi layouts keep the cwd buckets under sessions/ even when the root is the agent dir.
  const cwdRoots = [sessionsDir, join(sessionsDir, 'sessions')]
  for (const cwdRoot of cwdRoots) {
    for (const path of await listJsonlFiles(cwdRoot)) {
      logs.push({ path, sessionId: sessionIdForLog(path) })
    }
    for (const bucket of await listSubdirectories(cwdRoot)) {
      for (const path of await listJsonlFiles(join(cwdRoot, bucket))) {
        logs.push({ path, sessionId: sessionIdForLog(path) })
      }
    }
  }
  const unique = new Map(logs.map((log) => [log.path, log]))
  return [...unique.values()].sort((left, right) => left.path.localeCompare(right.path))
}
