import { stat } from 'node:fs/promises'
import type { SessionInspection, SessionState } from '../../contracts'
import { redactSecrets } from '../../redaction'
import type { createOrcaCli } from './orca-cli'
import type { SessionRecord } from './session-records'
import { stateOf, terminalOf } from './session-view'

export async function workspaceOf(path: string): Promise<SessionInspection['workspace']> {
  try {
    await stat(path)
    return 'present'
  } catch (error) {
    // Only "it is not there" counts; a permission or mount error proves nothing.
    return error instanceof Error && 'code' in error && error.code === 'ENOENT'
      ? 'missing'
      : 'unknown'
  }
}

export async function probeTerminal(
  cli: ReturnType<typeof createOrcaCli>,
  record: SessionRecord
): Promise<SessionState> {
  const { terminals } = await cli.terminals()
  const terminal = terminalOf(terminals, record)
  // Why: an Orca restart reissues handles, and close must address the current one.
  record.terminalHandle = terminal?.handle ?? record.terminalHandle
  return stateOf(terminal)
}

async function progressOf(
  cli: ReturnType<typeof createOrcaCli>,
  record: SessionRecord
): Promise<string | null> {
  // A finished run has nothing left to progress.
  if (record.result || record.closed) {
    return null
  }
  const [listed, agents] = await Promise.all([cli.terminals(), cli.agents()]).catch(() => [])
  const terminal = terminalOf(listed?.terminals ?? [], record)
  const agent = agents?.worktrees
    .find((entry) => entry.worktreeId === record.worktreeId)
    ?.agents.find(
      (entry) => entry.address === record.terminalHandle || entry.paneKey === record.paneKey
    )
  const seen = [terminal?.lastOutputAt, agent?.updatedAt].filter(
    (value): value is number => typeof value === 'number' && value > 0
  )
  return seen.length > 0 ? new Date(Math.max(...seen)).toISOString() : null
}

export async function inspect(
  cli: ReturnType<typeof createOrcaCli>,
  record: SessionRecord
): Promise<SessionInspection> {
  return {
    workspace: await workspaceOf(record.workspacePath),
    lastProgressAt: await progressOf(cli, record)
  }
}

const TAIL_LINES = 200

/** The terminal's last lines; a closed or restarted terminal has none, and triage goes on. */
export async function readTail(
  cli: ReturnType<typeof createOrcaCli>,
  record: SessionRecord | null | undefined
): Promise<string | null> {
  if (!record?.terminalHandle) {
    return null
  }
  return cli
    .readTerminal(record.terminalHandle, TAIL_LINES)
    .then((read) => redactSecrets(read.tail.join('\n')))
    .catch(() => null)
}

/** Null while Orca cannot be reached. */
export const agentRows = (cli: ReturnType<typeof createOrcaCli>) =>
  cli.agents().then(
    ({ worktrees }) => worktrees,
    () => null
  )
