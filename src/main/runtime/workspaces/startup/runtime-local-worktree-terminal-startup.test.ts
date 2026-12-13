// The workspace exists by the time its agent starts, so a caller refused from then on gets the workspace
// as the create's answer and nothing more: no prompt, no setup, no window asked to start the agent again.
// A retry with the same mutation then replays that answer instead of creating another workspace.
import { afterEach, expect, it, vi } from 'vitest'
import type { RuntimeTerminalCreate } from '../../../../shared/terminal/runtime/runtime-terminal-create-contract'
import type { Worktree } from '../../../../shared/worktree/types'
import type { RuntimeManagedWorktreeCreateArgs } from '../creation/runtime-managed-worktree-create-types'
import {
  startRuntimeLocalWorktreeTerminals,
  type RuntimeLocalWorktreeTerminalPorts
} from './runtime-local-worktree-terminal-startup'

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: startup reads only the new workspace's id and path.
const worktree = { id: 'wt-1', path: '/repo/wt-1' } as Worktree

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: startup reads back only the handle it is given.
const terminal = { handle: 'term-1' } as RuntimeTerminalCreate

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: an unspawned setup is reported back as it was given.
const setup = { runnerScriptPath: '/repo/setup.sh' } as Parameters<
  typeof startRuntimeLocalWorktreeTerminals
>[0]['setup']

afterEach(() => {
  vi.restoreAllMocks()
})

function terminalPorts(
  createTerminal: RuntimeLocalWorktreeTerminalPorts['createTerminal']
): RuntimeLocalWorktreeTerminalPorts {
  return {
    canSpawn: true,
    createTerminal,
    pasteDraft: vi.fn(),
    sendFollowup: vi.fn(),
    provision: vi.fn(async () => ({ setupSpawned: false, setupTerminalHandle: null })),
    activate: vi.fn()
  }
}

/** A create that owes its new workspace an agent, a draft, a prompt and a setup. */
function agentCreate(
  ports: RuntimeLocalWorktreeTerminalPorts,
  request: Pick<RuntimeManagedWorktreeCreateArgs, 'beforeEffect' | 'signal'> = {}
): Promise<unknown> {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  return startRuntimeLocalWorktreeTerminals({
    request: { activate: true, ...request },
    repo: { id: 'repo-1' },
    worktree,
    setup,
    startup: { command: 'claude' },
    draftPaste: { agent: 'claude', content: 'Summarize the change.' },
    startupFollowup: { agent: 'claude', prompt: 'Run the tests.' },
    ports
  })
}

const revoked = (): never => {
  throw new Error('plugin_approval_revoked')
}

/** Nothing more happened for it: no agent, no setup, no activation a window could retry the agent from. */
function expectNothingStarted(ports: RuntimeLocalWorktreeTerminalPorts, result: unknown): void {
  expect(result).toMatchObject({
    returnedSetup: setup,
    didSpawnSetup: false,
    didSpawnStartup: false,
    setupTerminalHandle: null,
    startupTerminalHandle: null
  })
  expect(ports.pasteDraft).not.toHaveBeenCalled()
  expect(ports.sendFollowup).not.toHaveBeenCalled()
  expect(ports.provision).not.toHaveBeenCalled()
  expect(ports.activate).not.toHaveBeenCalled()
}

it('answers with the workspace and starts no agent once its caller is refused while the startup terminal is prepared', async () => {
  let approved = true
  const ports = terminalPorts(async (_selector, options) => {
    await Promise.resolve()
    approved = false
    // Asked by the runtime right before it dispatches the PTY.
    options.onPtySpawnDispatched?.()
    return terminal
  })

  // The workspace exists: it stays the create's answer, so a retry replays it instead of creating another.
  const result = await agentCreate(ports, {
    beforeEffect: () => {
      if (!approved) {
        revoked()
      }
    }
  })

  expectNothingStarted(ports, result)
  expect(result).toMatchObject({
    warning: expect.stringContaining('startup agent was not started')
  })
})

it('answers with the workspace and starts no agent once its caller is refused after dispatch but before the provider spawns', async () => {
  let approved = true
  const ports = terminalPorts(async (_selector, options) => {
    options.onPtySpawnDispatched?.()
    // The launch hooks and preparation are awaited from there.
    await Promise.resolve()
    approved = false
    // Asked by the runtime where the provider spawns; its throw refuses the start.
    options.onBeforeProviderSpawn?.()
    return terminal
  })

  expectNothingStarted(
    ports,
    await agentCreate(ports, {
      beforeEffect: () => {
        if (!approved) {
          revoked()
        }
      }
    })
  )
})

it('delivers no prompt and says so once its caller is refused after the agent started', async () => {
  const ports = terminalPorts(async () => terminal)

  const result = await agentCreate(ports, { beforeEffect: revoked })

  // The agent is up and reported; only the prompt owed to it was withheld.
  expect(result).toMatchObject({
    didSpawnStartup: true,
    startupTerminalHandle: 'term-1',
    warning: expect.stringContaining('startup prompt was not sent')
  })
  expect(ports.pasteDraft).not.toHaveBeenCalled()
  expect(ports.sendFollowup).not.toHaveBeenCalled()
})

it('starts no agent once its request ends while the startup terminal is prepared', async () => {
  const request = new AbortController()
  const ports = terminalPorts(async () => {
    // The runtime refuses to spawn for a request that already ended.
    request.abort(new Error('request_aborted'))
    throw new Error('client_disconnected')
  })

  expectNothingStarted(ports, await agentCreate(ports, { signal: request.signal }))
})

it('hands an agent that failed to start to the window, but not one its caller was refused', async () => {
  const failed = terminalPorts(async () => {
    throw new Error('spawn failed')
  })

  await agentCreate(failed)

  // An agent that failed to start is started again where the user sees it.
  expect(failed.activate).toHaveBeenCalledWith(
    'repo-1',
    'wt-1',
    { command: 'claude' },
    setup,
    undefined
  )
})
