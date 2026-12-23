import { mkdir, readdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { RunOutcome } from '../../contracts'
import { scrubDeep } from '../../redaction'

/** `transcriptPath` is where the agent itself said it writes, whatever its profile folder. */
export type AgentSession = { agent: string; value: string; transcriptPath?: string }

export type SessionRecord = {
  id: string
  ticketId: string
  kind: 'repo' | 'folder'
  workspacePath: string
  worktreeId: string
  branch: string | null
  terminalHandle: string | null
  paneKey: string | null
  /** The agent's own session, kept because its host forgets it once the agent exits. */
  agentSession?: AgentSession
  /** The run this session belongs to; missing on records from older engines. */
  run?: { claimNumber: number; step: string; round?: number }
  /** Epoch ms, taken before the agent was launched. */
  startedAt?: number
  /** The permission prompt the agent is waiting on, and when (epoch ms) it was first seen. */
  permissionWait?: { prompt: string; since: number }
  /** What the agent asked its owner (null: it did not say), and when (epoch ms) that was first seen. */
  waiting?: { question: string | null; since: number }
  /** Lets this one agent ask for GitHub operations; only the token's hash is kept. */
  broker?: { tokenHash: string; repository: string | null }
  /** The agent is done, and its work waits for Quibo to be open. */
  finished?: { summary: string; commit: string | null }
  result?: RunOutcome
  /** Set only after Orca confirmed the terminal closed. */
  closed?: boolean
  cleaned?: boolean
}

/** One file per session, so a restarted engine still knows what it launched. */
export function createSessionRecords(directory: string) {
  const file = (id: string) => join(directory, `${encodeURIComponent(id)}.json`)

  async function read(id: string): Promise<SessionRecord | null> {
    try {
      // Only write() below produces these files.
      const record: SessionRecord = JSON.parse(await readFile(file(id), 'utf8'))
      return record
    } catch {
      return null
    }
  }

  async function write(record: SessionRecord): Promise<void> {
    await mkdir(directory, { recursive: true, mode: 0o700 })
    const temporary = `${file(record.id)}.${process.pid}.tmp`
    const { result, waiting, permissionWait, finished } = record
    const said = scrubDeep({ result, waiting, permissionWait, finished }, Infinity)
    await writeFile(temporary, JSON.stringify({ ...record, ...said }), { mode: 0o600 })
    await rename(temporary, file(record.id))
  }

  async function all(): Promise<SessionRecord[]> {
    const names = await readdir(directory).catch(() => [])
    const records = await Promise.all(
      names
        .filter((name) => name.endsWith('.json'))
        .map((name) => read(decodeURIComponent(name.slice(0, -5))))
    )
    return records.filter((record) => record !== null)
  }

  return { read, write, all }
}
