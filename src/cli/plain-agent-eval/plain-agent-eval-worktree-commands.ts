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
  return {
    outcome: { kind: 'terminal', handle: `term_new_${world.memory.launches}` },
    receipt: { detail: 'Opened as a terminal, your choice for this agent.' },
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

export function createWorktree(flags: Flags): Answer {
  const selector = text(flags, 'repo') ?? text(flags, 'project')
  const active = findWorktree('active')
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
    parentWorktreeId: parentId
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
