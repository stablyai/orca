// A folder workspace is registered before its agent starts, so a caller refused from then on still gets
// the workspace as the create's answer, and nothing more starts for it.
import { afterEach, expect, it, vi } from 'vitest'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { RuntimeTerminalCreate } from '../../../../shared/terminal/runtime/runtime-terminal-create-contract'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { RuntimeLocalWorktreeTerminalPorts } from '../startup/runtime-local-worktree-terminal-startup'
import type { RuntimeManagedWorktreeCreateArgs } from './runtime-managed-worktree-create-types'
import { createRuntimeFolderWorktree } from './runtime-folder-worktree-create'

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a folder create reads its repo's id, path, kind and name.
const repo = {
  id: 'repo-1',
  path: '/repo',
  displayName: 'Repo',
  badgeColor: 'blue',
  addedAt: 1,
  kind: 'folder'
} as Repo

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: startup reads back only the handle it is given.
const terminal = { handle: 'term-1' } as RuntimeTerminalCreate

const revoked = (): never => {
  throw new Error('plugin_approval_revoked')
}

afterEach(() => {
  vi.restoreAllMocks()
})

/** A folder create that owes its workspace an agent and a prompt. Its registration is all it persisted. */
async function folderCreate(
  request: Pick<RuntimeManagedWorktreeCreateArgs, 'beforeEffect' | 'signal'>,
  createTerminal: RuntimeLocalWorktreeTerminalPorts['createTerminal']
) {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  // A registration answers with what it stored, which the create reads back.
  const setWorktreeMeta = vi.fn((_target: unknown, meta: unknown) => meta)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a create without a setup script reads its settings and writes one registration.
  const store = {
    getSettings: () => ({ workspaceDir: '/repo', nestWorkspaces: false }),
    setWorktreeMeta,
    getProjectHostSetups: () => []
  } as unknown as RuntimeStore
  const terminals = {
    canSpawn: true,
    createTerminal: vi.fn(createTerminal),
    pasteDraft: vi.fn(),
    sendFollowup: vi.fn(),
    provision: vi.fn(),
    activate: vi.fn()
  }
  const activate = vi.fn()
  const result = await createRuntimeFolderWorktree({
    request: { repoSelector: 'id:repo-1', name: 'review', activate: true, ...request },
    repo,
    startup: { command: 'claude' },
    startupFollowup: { agent: 'claude', prompt: 'Run the tests.' },
    deps: {
      store,
      terminals,
      invalidateResolvedWorktrees: () => {},
      notifyWorktreesChanged: () => {},
      emitCreated: () => {},
      activate
    }
  })
  return { result, setWorktreeMeta, terminals, activate }
}

it('answers with the registered workspace and starts no agent once its caller is refused while the terminal is prepared', async () => {
  let approved = true
  const { result, setWorktreeMeta, terminals, activate } = await folderCreate(
    {
      beforeEffect: () => {
        if (!approved) {
          revoked()
        }
      }
    },
    async (_selector, options) => {
      approved = false
      // Asked by the runtime right before it dispatches the PTY.
      options.onPtySpawnDispatched?.()
      return terminal
    }
  )

  // The workspace was registered, so it stays the create's answer and a retry replays it.
  expect(setWorktreeMeta).toHaveBeenCalledTimes(1)
  expect(result.worktree.id).toBeTruthy()
  expect(result.startupTerminal).toBeUndefined()
  expect(result.warning).toContain('startup agent was not started')
  // No prompt, no shell seeded beside it, and no window asked to start the agent again.
  expect(terminals.createTerminal).toHaveBeenCalledTimes(1)
  expect(terminals.pasteDraft).not.toHaveBeenCalled()
  expect(terminals.sendFollowup).not.toHaveBeenCalled()
  expect(activate).not.toHaveBeenCalled()
})

it('withholds the prompt and says so once its caller is refused after the agent started', async () => {
  const { result, terminals, activate } = await folderCreate(
    { beforeEffect: revoked },
    async () => terminal
  )

  expect(result.startupTerminal).toMatchObject({ spawned: true, handle: 'term-1' })
  expect(result.warning).toContain('startup prompt was not sent')
  expect(terminals.sendFollowup).not.toHaveBeenCalled()
  // The agent is up: the workspace is shown as usual, with nothing left for a window to start.
  expect(activate).toHaveBeenCalledWith('repo-1', result.worktree.id, undefined, undefined)
})

it('hands an agent that failed to start to the window, but not one its caller was refused', async () => {
  const failed = await folderCreate({ beforeEffect: () => {} }, async () => {
    throw new Error('spawn failed')
  })

  expect(failed.activate).toHaveBeenCalledWith('repo-1', failed.result.worktree.id, undefined, {
    command: 'claude'
  })
  expect(failed.result.warning).toContain('Failed to create the startup terminal for /repo')
})
