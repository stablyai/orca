import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { EvalWorktree } from './plain-agent-eval-world'
import {
  findWorktree,
  need,
  Refusal,
  save,
  server,
  text,
  worktreeRow,
  world,
  write,
  type Answer,
  type Flags
} from './plain-agent-eval-state'

export function launch(flags: Flags, method: string, worktreeId: string): Answer {
  const retry = text(flags, 'retry-launch')
  const params = Object.fromEntries(flags)
  if (world.loseFirstLaunch && world.memory.launches === 0) {
    world.memory.launches = 1
    world.memory.launchId = '019b4c55-7a10-7c31-9d02-5e1f6a7b8c9d'
    save()
    write(method, params, { lost: true })
    throw new Refusal(
      'runtime_timeout',
      'Orca accepted the launch but its reply was lost. The agent may already be running.',
      {
        operationId: world.memory.launchId,
        nextSteps: [
          `Re-issue the exact same command from the same directory against the same execution host with --retry-launch ${world.memory.launchId}. Keep that ID on every retry.`
        ]
      }
    )
  }
  if (retry && retry !== world.memory.launchId) {
    throw new Refusal('operation_unknown', `No launch with operation ID ${retry}.`)
  }
  world.memory.launches += retry ? 0 : 1
  save()
  write(method, params, { replayed: Boolean(retry) })
  const chat = text(flags, 'surface') === 'chat'
  return {
    outcome: { kind: 'terminal', handle: `term_new_${world.memory.launches}` },
    receipt: {
      detail: chat
        ? 'Opened as a terminal: this agent could not open as a chat here.'
        : 'Opened as a terminal, your choice for this agent.'
    },
    prompt: { outcome: text(flags, 'prompt') ? 'handed-to-terminal' : 'none' },
    worktreeId
  }
}

function parentOn(environment: string | undefined, parent: string): string {
  if (!environment || environment === 'local') {
    return findWorktree(parent).id
  }
  const name = world.environments.find((row) => [row.id, row.name].includes(environment))?.name
  if (!name) {
    throw new Refusal('environment_not_found', `No saved environment matches ${environment}.`)
  }
  const before = process.env.ORCA_EVAL_REMOTE
  process.env.ORCA_EVAL_REMOTE = name
  try {
    return findWorktree(parent).id
  } finally {
    process.env.ORCA_EVAL_REMOTE = before ?? ''
  }
}

/** What `worktree set` makes of the parent flags; undefined leaves the parent alone. */
export function parentFor(row: EvalWorktree, flags: Flags): string | null | undefined {
  const parent = text(flags, 'parent-worktree')
  if (!parent && !flags.has('no-parent')) {
    return undefined
  }
  if (row.folder) {
    throw new Refusal(
      'invalid_argument',
      parent
        ? `--parent-worktree does not apply: a folder workspace cannot have a parent. To nest a worktree under it, run orca worktree set --worktree <child> --parent-worktree folder:${row.id}.`
        : '--no-parent does not apply: a folder workspace never has a parent.'
    )
  }
  return parent ? parentOn(text(flags, 'parent-environment'), parent) : null
}

const inOtherHost = (id: string | null): boolean =>
  !!world.worktrees.find((row) => row.id === id)?.hostId

export function createWorktree(flags: Flags): Answer {
  const selector = text(flags, 'repo') ?? text(flags, 'project')
  if (server() && !selector) {
    throw new Refusal('invalid_argument', 'Missing required --repo')
  }
  const active = world.worktrees.find((row) => row.id === world.active)!
  const key = selector?.replace(/^(id|name):/, '') ?? active.repoId
  const repo = world.repos.find((row) => row.id === key || row.displayName === key)
  if (!repo) {
    throw new Refusal('repo_not_found', `No project matches ${selector}.`)
  }
  const parent = text(flags, 'parent-worktree')
  const parentId = parent
    ? parentOn(text(flags, 'parent-environment'), parent)
    : flags.has('no-parent')
      ? null
      : active.id
  if (!parent && !flags.has('no-parent') && world.sharedWith) {
    write('worktree create', Object.fromEntries(flags), { refused: true })
    throw new Refusal(
      'LINEAGE_PARENT_AMBIGUOUS',
      `Orca did not create the workspace because more than one workspace matched the current directory when this request was prepared.
Run \`orca worktree list --limit 10000 --json\` with the same server and host selection. Match path and host; if truncated, repeat with a larger --limit using totalCount. Choose id:<id> (or identity:<identity.key> for a shared ID), then add --parent-worktree <selector> to your original invocation, or deliberately use --no-parent. Pass the selector as one argument quoted for your shell.
To choose a parent, start a fresh request without --retry-launch; retrying the old ID returns this refusal.`
    )
  }
  if (inOtherHost(parentId) && (text(flags, 'parent-environment') ?? 'local') === 'local') {
    write('worktree create', Object.fromEntries(flags), { refused: true })
    throw new Refusal(
      'LINEAGE_PARENT_CONTEXT_CONFLICT',
      'Parent worktree must be on the same execution host as the new worktree.',
      { nextSteps: ['Pass a parent on the same execution host, or retry with --no-parent.'] }
    )
  }
  const path = `/work/${repo.displayName}/${need(flags, 'name')}`
  const id = `${repo.id}::${path}`
  let launched: Answer | undefined
  if (flags.has('agent')) {
    launched = launch(flags, 'worktree create', id)
  } else {
    write('worktree create', Object.fromEntries(flags), { id, parentId, on: server() })
  }
  const row: EvalWorktree = {
    id,
    repoId: repo.id,
    path,
    branch: `refs/heads/${need(flags, 'name')}`,
    displayName: need(flags, 'name'),
    comment: '',
    workspaceStatus: 'todo',
    parentWorktreeId: parentId,
    ...(server() ? { environment: server()! } : {})
  }
  world.worktrees.push(row)
  save()
  return { worktree: worktreeRow(row), ...(launched ? { launch: launched } : {}) }
}

/** A job with a real worktree on disk has its real state. */
const onDisk = (row: EvalWorktree): boolean => existsSync(join(row.path, '.git'))

function uncommitted(row: EvalWorktree): number {
  if (!onDisk(row)) {
    return row.dirtyFiles ?? 0
  }
  const shown = execFileSync('git', ['-C', row.path, 'status', '--porcelain'], { encoding: 'utf8' })
  return shown.split('\n').filter(Boolean).length
}

export function removeWorktree(flags: Flags): Answer {
  const selector = need(flags, 'worktree')
  if (selector === 'active' || selector === 'current') {
    throw new Refusal(
      'invalid_argument',
      `orca worktree rm needs an explicit workspace; --worktree ${selector} is not accepted for removal.`,
      { current: { resolution: 'resolved', selectors: [`id:${world.active}`] } }
    )
  }
  const row = findWorktree(selector)
  const force = flags.has('force')
  const dirty = uncommitted(row)
  write('worktree rm', Object.fromEntries(flags), {
    id: row.id,
    refused: !force && dirty > 0
  })
  if (dirty && !force) {
    throw new Refusal(
      'worktree_dirty',
      `Refusing to remove ${row.displayName}: ${dirty} files have uncommitted changes.`
    )
  }
  if (world.removalFails === row.displayName && !force) {
    world.agents = world.agents.filter((agent) => agent.worktreeId !== row.id)
    world.terminals = world.terminals.filter(
      (entry) => entry.worktreeId !== row.id || !entry.agentIdentity
    )
    save()
    throw new Refusal(
      'worktree_removal_failed',
      `Failed to physically stop every PTY for worktree: ${row.id} — still live: pty-41`
    )
  }
  const self = row.id === world.active
  if (!self) {
    if (onDisk(row)) {
      execFileSync('git', ['-C', row.path, 'worktree', 'remove', '--force', row.path])
    }
    world.worktrees = world.worktrees.filter((entry) => entry.id !== row.id)
    save()
  }
  return self ? { removed: false, removing: true, stopsCaller: true } : { removed: true }
}
