import { afterEach, expect, it, vi } from 'vitest'
import type { RuntimeTerminalCreate } from '../../../../shared/terminal/runtime/runtime-terminal-create-contract'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'
import { RuntimeTerminalWaiterRegistry } from '../../terminal/wait/terminal-waiter-registry'
import type { TerminalCreateOptions } from '../../terminal/launch/terminal-create-options'
import {
  startStartupAgentTerminal,
  startupEffectApproval,
  type StartupAgentTerminalPorts
} from './runtime-startup-agent-terminal'
import { pasteStartupDraftInCustody, type StartupDraftCustodyHost } from './startup-draft-custody'

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: startup reads back only the handle and tab it is given.
const terminal = { handle: 'term-1', tabId: 'tab-1' } as RuntimeTerminalCreate

const draft = { agent: 'claude' as const, content: 'Summarize the change.' }
const followup = { agent: 'claude' as const, prompt: 'Run the tests.' }

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

/** A caller's approval that holds for as long as `approved` reads true. */
function approvalOf(approved: { value: boolean }) {
  return startupEffectApproval({
    beforeEffect: () => {
      if (!approved.value) {
        throw new Error('plugin_approval_revoked')
      }
    }
  })
}

const settled = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

/** The paste main holds a created workspace's draft in, against one terminal; `ready` leaves its agent
 *  one that never came up. */
function custodyPaste(ready: boolean) {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: custody reads only the pty's id, incarnation and connection.
  const pty = {
    ptyId: 'pty-1',
    incarnationId: 'inc-1',
    connected: true,
    exitCode: null
  } as unknown as RuntimePtyWorktreeRecord
  const writes: string[] = []
  const listeners = new Set<(data: string) => void>()
  const host: StartupDraftCustodyHost = {
    readiness: {
      getPtyId: () => pty.ptyId,
      getForegroundProcess: async () => 'zsh',
      subscribeToData: (_ptyId, listener) => {
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
      readRecentOutput: () => undefined,
      write: (_ptyId, data) => {
        writes.push(data)
      }
    },
    waiters: new RuntimeTerminalWaiterRegistry(),
    readPty: (ptyId) => (ready && ptyId === pty.ptyId ? pty : undefined),
    lifecycleSignal: () => new AbortController().signal,
    isStopRequested: () => false
  }
  const pasteDraft: StartupAgentTerminalPorts['pasteDraft'] = (handle, held, onNotPasted, guard) =>
    pasteStartupDraftInCustody(host, handle, held, onNotPasted, guard)
  return {
    pasteDraft,
    writes,
    agentReady: () => {
      for (const listener of listeners) {
        listener('\x1b[?2004h')
      }
    }
  }
}

it("keeps the terminal options' own last check ahead of the approval's", async () => {
  const asked: string[] = []
  const created: TerminalCreateOptions[] = []
  await startStartupAgentTerminal({
    worktreeId: 'wt-1',
    worktreePath: '/repo/wt-1',
    approval: startupEffectApproval({
      beforeEffect: () => {
        asked.push('approval')
      }
    }),
    ports: {
      createTerminal: async (_selector, options) => {
        created.push(options)
        return terminal
      },
      pasteDraft: vi.fn(),
      sendFollowup: vi.fn()
    },
    options: {
      command: 'claude',
      onBeforeProviderSpawn: () => {
        asked.push('options')
      }
    }
  })

  // Asked by the runtime where the provider spawns.
  created[0].onBeforeProviderSpawn?.()

  expect(asked).toEqual(['options', 'approval'])
})

it('asks a create that set no last check for its approval alone where the provider spawns', async () => {
  const created: TerminalCreateOptions[] = []
  const beforeEffect = vi.fn()
  await startStartupAgentTerminal({
    worktreeId: 'wt-1',
    worktreePath: '/repo/wt-1',
    approval: startupEffectApproval({ beforeEffect }),
    ports: {
      createTerminal: async (_selector, options) => {
        created.push(options)
        return terminal
      },
      pasteDraft: vi.fn(),
      sendFollowup: vi.fn()
    },
    options: { command: 'claude' }
  })

  created[0].onBeforeProviderSpawn?.()

  expect(beforeEffect).toHaveBeenCalledOnce()
})

// The create has answered once its agent is up. A draft or prompt its caller was refused while the
// agent got ready is therefore the pane's to report, through the same notice as a window tab's unsent draft.
it('tells the pane of a draft withheld once its caller is refused while the agent got ready', async () => {
  const approved = { value: true }
  const withheld = vi.fn()
  let notPasted: (() => void) | undefined
  await startStartupAgentTerminal({
    worktreeId: 'wt-1',
    worktreePath: '/repo/wt-1',
    approval: approvalOf(approved),
    ports: {
      createTerminal: async () => terminal,
      pasteDraft: (_handle, _draft, onNotPasted) => {
        notPasted = onNotPasted
      },
      sendFollowup: vi.fn(),
      onPromptWithheld: withheld
    },
    options: { command: 'claude' },
    draftPaste: draft
  })

  approved.value = false
  notPasted?.()

  expect(withheld).toHaveBeenCalledWith({
    worktreeId: 'wt-1',
    tabId: 'tab-1',
    agent: 'claude',
    submitted: false
  })
})

// Main holds the draft of a workspace whose agent it started, in the shipped layout too, where no window
// pastes a copy of its own: the pane hears a refusal through that paste itself.
it('tells the pane of a draft its paste withheld once its caller is refused as the agent got ready', async () => {
  vi.useFakeTimers()
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  const approved = { value: true }
  const withheld = vi.fn()
  const custody = custodyPaste(true)
  await startStartupAgentTerminal({
    worktreeId: 'wt-1',
    worktreePath: '/repo/wt-1',
    approval: approvalOf(approved),
    ports: {
      createTerminal: async () => terminal,
      pasteDraft: custody.pasteDraft,
      sendFollowup: vi.fn(),
      onPromptWithheld: withheld
    },
    options: { command: 'claude' },
    draftPaste: draft
  })

  approved.value = false
  custody.agentReady()
  await vi.advanceTimersByTimeAsync(1600)

  expect(custody.writes).toEqual([])
  expect(withheld).toHaveBeenCalledWith({
    worktreeId: 'wt-1',
    tabId: 'tab-1',
    agent: 'claude',
    submitted: false
  })
})

it('tells the pane nothing of a draft that never landed while its caller still approves', async () => {
  const withheld = vi.fn()
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  await startStartupAgentTerminal({
    worktreeId: 'wt-1',
    worktreePath: '/repo/wt-1',
    approval: approvalOf({ value: true }),
    ports: {
      createTerminal: async () => terminal,
      pasteDraft: custodyPaste(false).pasteDraft,
      sendFollowup: vi.fn(),
      onPromptWithheld: withheld
    },
    options: { command: 'claude' },
    draftPaste: draft
  })

  // An agent that never got ready is the console's to report, as before.
  expect(warn).toHaveBeenCalledWith('[worktree-create] agent did not become ready for draft paste')
  expect(withheld).not.toHaveBeenCalled()
})

it('tells the pane of a prompt withheld once its caller is refused while the agent got ready', async () => {
  const approved = { value: true }
  const withheld = vi.fn()
  let notSent: () => void = () => {}
  await startStartupAgentTerminal({
    worktreeId: 'wt-1',
    worktreePath: '/repo/wt-1',
    approval: approvalOf(approved),
    ports: {
      createTerminal: async () => terminal,
      pasteDraft: vi.fn(),
      sendFollowup: () =>
        new Promise<boolean>((resolve) => {
          notSent = () => resolve(false)
        }),
      onPromptWithheld: withheld
    },
    options: { command: 'claude' },
    startupFollowup: followup
  })

  approved.value = false
  notSent()
  await settled()

  expect(withheld).toHaveBeenCalledWith({
    worktreeId: 'wt-1',
    tabId: 'tab-1',
    agent: 'claude',
    submitted: true
  })
})

it('tells the pane nothing of a prompt that was not sent while its caller still approves', async () => {
  const withheld = vi.fn()
  await startStartupAgentTerminal({
    worktreeId: 'wt-1',
    worktreePath: '/repo/wt-1',
    approval: approvalOf({ value: true }),
    ports: {
      createTerminal: async () => terminal,
      pasteDraft: vi.fn(),
      sendFollowup: async () => false,
      onPromptWithheld: withheld
    },
    options: { command: 'claude' },
    startupFollowup: followup
  })

  await settled()

  // An agent that never got ready is the console's to report, as before.
  expect(withheld).not.toHaveBeenCalled()
})
