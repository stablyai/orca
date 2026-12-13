// A folder workspace is registered before its agent starts, so a caller refused from then on still gets
// the workspace as the create's answer, and nothing more starts for it. Refused before that, it gets no
// workspace at all.
import { afterEach, expect, it, vi } from 'vitest'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { RuntimeTerminalCreate } from '../../../../shared/terminal/runtime/runtime-terminal-create-contract'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { RuntimeLocalWorktreeTerminalPorts } from '../startup/runtime-local-worktree-terminal-startup'
import type { RuntimeManagedWorktreeCreateArgs } from './runtime-managed-worktree-create-types'
import type * as PlainFolderTaskFolderPlan from '../task-folder/plain-folder-task-folder-plan'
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

/** Runs where the create awaits between its first approval and its registration. */
let duringTaskFolder: (() => void) | undefined

vi.mock('../task-folder/plain-folder-task-folder-plan', async (importOriginal) => {
  const actual = await importOriginal<typeof PlainFolderTaskFolderPlan>()
  return {
    ...actual,
    maybeMaterializePlainFolderTaskFolder: async (
      ...args: Parameters<typeof actual.maybeMaterializePlainFolderTaskFolder>
    ) => {
      duringTaskFolder?.()
      return actual.maybeMaterializePlainFolderTaskFolder(...args)
    }
  }
})

const revoked = (): never => {
  throw new Error('plugin_approval_revoked')
}

afterEach(() => {
  duringTaskFolder = undefined
  vi.restoreAllMocks()
})

/** A folder create that owes its workspace an agent and a prompt. Its registration is all it persisted. */
function folderCreate(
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
  const created = createRuntimeFolderWorktree({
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
  return { created, setWorktreeMeta, terminals, activate }
}

it('answers with the registered workspace and starts no agent once its caller is refused while the terminal is prepared', async () => {
  let approved = true
  const create = folderCreate(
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
  const { setWorktreeMeta, terminals, activate } = create

  // The workspace was registered, so it stays the create's answer and a retry replays it.
  const result = await create.created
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
  let approved = true
  const create = folderCreate(
    {
      beforeEffect: () => {
        if (!approved) {
          revoked()
        }
      }
    },
    async () => {
      // The agent is up; its caller is refused from here on.
      approved = false
      return terminal
    }
  )
  const { terminals, activate } = create

  const result = await create.created

  expect(result.startupTerminal).toMatchObject({ spawned: true, handle: 'term-1' })
  expect(result.warning).toContain('startup prompt was not sent')
  expect(terminals.sendFollowup).not.toHaveBeenCalled()
  // The agent is up: the workspace is shown as usual, with nothing left for a window to start.
  expect(activate).toHaveBeenCalledWith('repo-1', result.worktree.id, undefined, undefined)
})

it('hands an agent that failed to start to the window, but not one its caller was refused', async () => {
  const failed = folderCreate({ beforeEffect: () => {} }, async () => {
    throw new Error('spawn failed')
  })

  const result = await failed.created
  expect(failed.activate).toHaveBeenCalledWith('repo-1', result.worktree.id, undefined, {
    command: 'claude'
  })
  expect(result.warning).toContain('Failed to create the startup terminal for /repo')
})

it('registers no workspace once its caller is refused while its task folder is prepared', async () => {
  let approved = true
  duringTaskFolder = () => {
    approved = false
  }
  const refused = folderCreate(
    {
      beforeEffect: () => {
        if (!approved) {
          revoked()
        }
      }
    },
    async () => terminal
  )

  // Nothing was registered, so the refusal leaves no workspace to replay or remove.
  await expect(refused.created).rejects.toThrow('plugin_approval_revoked')
  expect(refused.setWorktreeMeta).not.toHaveBeenCalled()
  expect(refused.terminals.createTerminal).not.toHaveBeenCalled()
})

it('registers no workspace once its request ended while its task folder is prepared', async () => {
  const request = new AbortController()
  duringTaskFolder = () => request.abort(new Error('request_aborted'))
  const ended = folderCreate({ signal: request.signal }, async () => terminal)

  await expect(ended.created).rejects.toThrow('request_aborted')
  expect(ended.setWorktreeMeta).not.toHaveBeenCalled()
  expect(ended.terminals.createTerminal).not.toHaveBeenCalled()
})
