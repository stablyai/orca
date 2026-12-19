import { stat } from 'node:fs/promises'
import type { SessionInspection } from '../../contracts'
import type { createOrcaCli } from './orca-cli'
import type { SessionRecord } from './session-records'

async function workspaceOf(path: string): Promise<SessionInspection['workspace']> {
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

async function progressOf(
  cli: ReturnType<typeof createOrcaCli>,
  record: SessionRecord
): Promise<string | null> {
  // A finished run has nothing left to progress.
  if (record.result || record.closed) {
    return null
  }
  const [listed, agents] = await Promise.all([cli.terminals(), cli.agents()]).catch(() => [])
  const terminal = listed?.terminals.find((entry) => entry.handle === record.terminalHandle)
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
