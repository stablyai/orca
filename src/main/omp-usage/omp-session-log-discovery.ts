import { readdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, extname, join, resolve } from 'node:path'
import { isFileMissing } from '../../shared/errors/errno-code'
import { readEnvironmentVariable } from '../../shared/shell/launch/environment-overlay'
import {
  ompProfileSessionsDirs,
  resolveOmpSessionsDir
} from '../ai-vault/scanners/omp/omp-session-root'
import { expandLeadingHomePath } from '../filesystem/home-path-expansion'

const TRANSCRIPT_EXTENSION = '.jsonl'
// Task transcripts nest in a stem-named dir beside their parent; bound malformed or cyclic trees.
const MAX_SUBAGENT_DEPTH = 4
// OMP names transcripts `<stamp>_<uuid>.jsonl`.
const SESSION_FILE_UUID = /_([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i

export type OmpSessionLogRef = {
  path: string
  /** Roll subagent usage into its top-level session. */
  sessionId: string
  /** Pi writes to this folder too, so a log without an OMP-only record is Pi's. */
  sharedWithPi: boolean
}

/** Mirrors Pi's getSessionsDir(); OMP lands here under PI_CODING_AGENT_DIR or PI_CONFIG_DIR=.pi. */
function piSessionsDir(): string {
  const home = homedir()
  const agentDir =
    readEnvironmentVariable(process.env, 'PI_CODING_AGENT_DIR', process.platform) ||
    join(home, '.pi', 'agent')
  return join(resolve(expandLeadingHomePath(agentDir, home)), 'sessions')
}

async function listEntries(
  dirPath: string,
  options: { reportUnreadable?: boolean } = {}
): Promise<{ dirs: string[]; transcripts: string[] }> {
  try {
    const entries = await readdir(dirPath, { withFileTypes: true })
    return {
      dirs: entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name),
      transcripts: entries
        .filter((entry) => entry.isFile() && extname(entry.name) === TRANSCRIPT_EXTENSION)
        .map((entry) => entry.name)
    }
  } catch (error) {
    // Missing roots mean no data; other unreadable roots must surface scan errors.
    if (options.reportUnreadable && !isFileMissing(error)) {
      throw error
    }
    return { dirs: [], transcripts: [] }
  }
}

function sessionIdFromTranscript(transcriptPath: string): string {
  const stem = basename(transcriptPath, TRANSCRIPT_EXTENSION)
  return SESSION_FILE_UUID.exec(stem)?.[1] ?? stem
}

async function collectSubagentLogs(
  transcriptPath: string,
  sessionId: string,
  depth: number,
  logs: OmpSessionLogRef[]
): Promise<void> {
  if (depth > MAX_SUBAGENT_DEPTH) {
    return
  }
  const artifactDir = transcriptPath.slice(0, -TRANSCRIPT_EXTENSION.length)
  for (const name of (await listEntries(artifactDir)).transcripts) {
    const childPath = join(artifactDir, name)
    // Pi never nests logs, and its scanner does not read this deep.
    logs.push({ path: childPath, sessionId, sharedWithPi: false })
    await collectSubagentLogs(childPath, sessionId, depth + 1, logs)
  }
}

export function defaultOmpSessionsDirs(): string[] {
  return [...new Set([resolveOmpSessionsDir(), ...ompProfileSessionsDirs()])].filter(Boolean)
}

/** Sorted paths make duplicate ownership deterministic. */
export async function listOmpSessionLogFiles(
  sessionsDirs = defaultOmpSessionsDirs()
): Promise<OmpSessionLogRef[]> {
  const logs: OmpSessionLogRef[] = []
  const seen = new Set<string>()
  const piDir = piSessionsDir()
  for (const [index, sessionsDir] of sessionsDirs.entries()) {
    // Only the primary root's failure is an error; profile roots are discovered opportunistically.
    const root = await listEntries(sessionsDir, { reportUnreadable: index === 0 })
    for (const bucket of root.dirs) {
      const bucketDir = join(sessionsDir, bucket)
      for (const name of (await listEntries(bucketDir)).transcripts) {
        const path = join(bucketDir, name)
        if (seen.has(path)) {
          continue
        }
        seen.add(path)
        const sessionId = sessionIdFromTranscript(path)
        logs.push({ path, sessionId, sharedWithPi: sessionsDir === piDir })
        await collectSubagentLogs(path, sessionId, 1, logs)
      }
    }
  }
  return logs.sort((left, right) => left.path.localeCompare(right.path))
}
