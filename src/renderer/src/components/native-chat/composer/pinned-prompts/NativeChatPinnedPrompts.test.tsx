// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useAppStore } from '@/store/index'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import type { TerminalAgentQuickCommand } from '#shared/terminal/quick-commands/terminal-quick-command-types'
import { FLOATING_TERMINAL_WORKTREE_ID } from '#shared/workspace/identity/floating-workspace-id'
import type { NativeChatStructuredComposerTransport } from '../submit/native-chat-structured-composer-transport'
import { NativeChatPinnedPrompts } from './NativeChatPinnedPromptButtons'

const initial = useAppStore.getState()
const prompt = (
  id: string,
  label: string,
  agent: TerminalAgentQuickCommand['agent']
): TerminalAgentQuickCommand => ({
  id,
  label,
  agent,
  action: 'agent-prompt',
  prompt: 'Go',
  scope: { type: 'global' }
})

function show(overrides: Partial<NativeChatStructuredComposerTransport> = {}, sendsWait = false) {
  const transport: NativeChatStructuredComposerTransport = {
    capturePresentation: () => () => true,
    optionsSurface: {
      getSnapshot: () => [],
      setOption: vi.fn(),
      invokeAction: vi.fn(),
      subscribe: () => () => {}
    },
    sessionId: 'session',
    runtimeEnvironmentId: null,
    send: vi.fn(() => true),
    dispatchCommand: vi.fn(async () => ({ handled: false, accepted: false, error: null })),
    onError: vi.fn(),
    optionSnapshot: [],
    runtime: 'local',
    ...overrides
  }
  render(
    <TooltipProvider>
      <NativeChatPinnedPrompts
        agent="claude"
        worktreeId={FLOATING_TERMINAL_WORKTREE_ID}
        transport={transport}
        sendsWait={sendsWait}
      />
    </TooltipProvider>
  )
}

describe('NativeChatPinnedPrompts', () => {
  beforeEach(() => {
    useAppStore.setState({
      settings: {
        ...getDefaultSettings('/home/person'),
        terminalQuickCommands: [
          prompt('a', 'For Claude', 'claude'),
          prompt('b', 'For Codex', 'codex')
        ],
        nativeChatPinnedPrompts: [
          { hostId: 'local', commandId: 'a' },
          { hostId: 'local', commandId: 'b' }
        ]
      }
    })
  })
  afterEach(() => {
    cleanup()
    useAppStore.setState(initial, true)
  })

  it('offers the prompts of the agent the next message goes to', () => {
    show({
      harnessSwitch: {
        activeAgent: 'claude',
        pendingSwitch: { agent: 'codex' },
        selectedAgent: 'codex',
        switching: false,
        switchTo: async () => true,
        targetSelection: { agent: 'codex' }
      }
    })
    expect(screen.getAllByRole('button').map((button) => button.textContent)).toEqual(['For Codex'])
  })

  it('holds its buttons until the chat has opened', () => {
    show({ sessionPending: true })
    expect(screen.getByRole('button', { name: 'For Claude' }).getAttribute('aria-disabled')).toBe(
      'true'
    )
  })

  it.each([
    ['a host that cannot queue', { action: 'steer', offersChoice: false }, 'true'],
    ['typed follow-ups that steer', { action: 'steer', offersChoice: true }, null],
    ['typed follow-ups that queue', { action: 'queue', offersChoice: true }, null]
  ] as const)('never cuts into the running turn, with %s', (_, sendFollowUp, disabled) => {
    show({ sendFollowUp }, true)
    expect(screen.getByRole('button', { name: 'For Claude' }).getAttribute('aria-disabled')).toBe(
      disabled
    )
  })

  it('takes a press while idle on a host that cannot queue', () => {
    show({ sendFollowUp: { action: 'steer', offersChoice: false } })
    expect(
      screen.getByRole('button', { name: 'For Claude' }).getAttribute('aria-disabled')
    ).toBeNull()
  })
})
