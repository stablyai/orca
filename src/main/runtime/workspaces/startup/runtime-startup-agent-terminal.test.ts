import { expect, it, vi } from 'vitest'
import type { RuntimeTerminalCreate } from '../../../../shared/terminal/runtime/runtime-terminal-create-contract'
import type { TerminalCreateOptions } from '../../terminal/launch/terminal-create-options'
import { startStartupAgentTerminal, startupEffectApproval } from './runtime-startup-agent-terminal'

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: startup reads back only the handle and tab it is given.
const terminal = { handle: 'term-1', tabId: 'tab-1' } as RuntimeTerminalCreate

const draft = { agent: 'claude' as const, content: 'Summarize the change.' }
const followup = { agent: 'claude' as const, prompt: 'Run the tests.' }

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
