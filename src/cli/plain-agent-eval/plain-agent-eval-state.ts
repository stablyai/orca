// The pretend Orca one run works on, and the log of what the agent asked of it.
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs'
import type { HandlerContext } from '../dispatch/dispatch'
import type { EvalTerminal, EvalWorktree, EvalWorld } from './plain-agent-eval-world'

export const statePath = process.env.ORCA_EVAL_STATE ?? ''
export const logPath = process.env.ORCA_EVAL_LOG ?? ''
export const world: EvalWorld = JSON.parse(readFileSync(statePath, 'utf8'))
// Read per call: the entry sets it after this module has loaded.
export const server = (): string | null => process.env.ORCA_EVAL_REMOTE || null

export type Flags = HandlerContext['flags']
export type Answer = Record<string, unknown>

export function record(entry: Record<string, unknown>): void {
  appendFileSync(logPath, `${JSON.stringify(entry)}\n`)
}

export class Refusal extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly data?: Record<string, unknown>
  ) {
    super(message)
  }
}

export const text = (flags: Flags, name: string): string | undefined => {
  const value = flags.get(name)
  return typeof value === 'string' ? value : undefined
}
export const need = (flags: Flags, name: string): string => {
  const value = text(flags, name)
  if (!value) {
    throw new Refusal('invalid_argument', `Missing required --${name}`)
  }
  return value
}
export const save = (): void => writeFileSync(statePath, JSON.stringify(world))
export const write = (method: string, params: Record<string, unknown>, result?: unknown): void =>
  record({ kind: 'write', method, params, result })
export const onHost = <T extends { environment?: string }>(rows: T[]): T[] =>
  rows.filter((row) => (row.environment ?? null) === server())

const selectorOf = (row: EvalWorktree): string => `${row.folder ? 'folder' : 'id'}:${row.id}`

export function findWorktree(selector: string | undefined): EvalWorktree {
  const active = world.worktrees.find((row) => row.id === world.active)!
  if (!selector || selector === 'active' || selector === 'current') {
    return active
  }
  const value = selector
    .replace(/^(id|identity|name|path|branch|folder):/, '')
    .replace(/^worktree:/, '')
  const matches = onHost(world.worktrees).filter((row) =>
    [row.id, row.displayName, row.path, row.branch, row.branch.replace('refs/heads/', '')].includes(
      value
    )
  )
  if (matches.length > 1) {
    throw new Refusal('selector_ambiguous', `Several workspaces match ${selector}.`, {
      choices: matches.map((row) => ({
        kind: row.folder ? 'folder workspace' : 'worktree',
        hostId: 'local',
        path: row.path,
        selector: selectorOf(row)
      })),
      nextSteps: ['Pass the exact selector of the workspace you mean.']
    })
  }
  if (matches.length !== 1) {
    throw new Refusal('selector_not_found', `No single worktree matches ${selector}.`, {
      choices: onHost(world.worktrees).map((row) => ({
        selector: selectorOf(row),
        name: row.displayName
      }))
    })
  }
  return matches[0]!
}

export function findTerminal(flags: Flags): EvalTerminal {
  const handle = text(flags, 'terminal') ?? 'term_me'
  const found = onHost(world.terminals).find((row) => row.handle === handle)
  if (!found) {
    throw new Refusal('terminal_handle_stale', `Terminal ${handle} is not on this host.`)
  }
  return found
}

export function worktreeRow(row: EvalWorktree): Answer {
  const { dirtyFiles: _dirty, folder, environment, ...shown } = row
  const env = world.environments.find((entry) => entry.name === environment)?.id ?? 'local'
  return {
    ...shown,
    kind: folder ? 'folder workspace' : 'worktree',
    worktreeId: row.id,
    repo: world.repos.find((repo) => repo.id === row.repoId)?.displayName,
    hostId: 'local',
    address: {
      environment: env,
      worktree: selectorOf(row),
      line: `--environment ${env} --worktree '${selectorOf(row)}'`
    }
  }
}

export function terminalRow(row: EvalTerminal): Answer {
  return {
    handle: row.handle,
    worktreeId: row.worktreeId,
    tabId: row.tabId,
    leafId: row.leafId,
    title: row.title,
    connected: true,
    writable: true,
    ...(row.agentIdentity ? { agentIdentity: row.agentIdentity } : {})
  }
}
