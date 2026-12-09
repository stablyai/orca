// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { AGENT_CHAT_PERMISSION_MODE_OPTION_ID } from '../../../../../../../shared/agent-launch/permissions/agent-chat-permission-mode'
import type {
  SessionOptionDescriptor,
  SessionOptionsSurface
} from '../../../../../../../shared/native-chat/input/native-chat-session-options'
import type { QueuedMessageCard } from '../../../../../../../shared/agent-session/view/structured-agent-session-queued-cards'
import { clearDraftMemoryForTests } from '../../../drafts/native-chat-composer-draft-memory'
import {
  hydrateNativeChatComposerDrafts,
  resetNativeChatComposerDraftLoadForTests
} from '../../../drafts/native-chat-composer-draft-load'
import { resetNativeChatComposerDraftPersistenceForTests } from '../../../drafts/native-chat-composer-draft-persistence'
import {
  createMemoryNativeChatComposerDraftStorage,
  setNativeChatComposerDraftStorageForTests
} from '../../../drafts/native-chat-composer-draft-storage'
import {
  useNativeChatHarnessSwitch,
  type NativeChatHarnessSwitchControl
} from '../structured/use-native-chat-harness-switch'
import { NativeChatComposerPermissionPicker } from './NativeChatPermissionModePicker'

const { released } = vi.hoisted(() => ({
  released: vi.fn(() => true)
}))

vi.mock(
  '../../../../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch-release',
  () => ({
    isAgentSessionProviderSwitchReleased: released
  })
)

const FULL_ACCESS_CLAUDE_SNAPSHOT: SessionOptionDescriptor[] = [
  {
    id: AGENT_CHAT_PERMISSION_MODE_OPTION_ID,
    label: 'Permissions',
    transport: 'agent-session',
    settable: true,
    valueSource: 'reported',
    kind: {
      type: 'select',
      currentValue: 'full-access',
      choices: [
        { value: 'ask', label: 'Ask for approval' },
        { value: 'accept-edits', label: 'Accept edits' },
        { value: 'auto', label: 'Auto' },
        { value: 'full-access', label: 'Full access' }
      ]
    }
  }
]

const noopSurface: SessionOptionsSurface = {
  getSnapshot: () => FULL_ACCESS_CLAUDE_SNAPSHOT,
  setOption: vi.fn(async () => ({ applied: true, snapshot: [] })),
  invokeAction: vi.fn(async () => ({ applied: true, snapshot: [] })),
  subscribe: () => () => {}
}

beforeEach(async () => {
  setNativeChatComposerDraftStorageForTests(createMemoryNativeChatComposerDraftStorage())
  resetNativeChatComposerDraftLoadForTests()
  await hydrateNativeChatComposerDrafts()
})

afterEach(() => {
  cleanup()
  released.mockReturnValue(true)
  clearDraftMemoryForTests()
  resetNativeChatComposerDraftPersistenceForTests()
  setNativeChatComposerDraftStorageForTests(null)
  vi.restoreAllMocks()
})

function Harness({
  snapshot = FULL_ACCESS_CLAUDE_SNAPSHOT,
  queuedCards,
  onControl
}: {
  snapshot?: readonly SessionOptionDescriptor[]
  queuedCards?: readonly QueuedMessageCard[]
  onControl: (control: NativeChatHarnessSwitchControl | null) => void
}) {
  const harnessSwitch = useNativeChatHarnessSwitch({
    sessionId: 'session-perm-sync',
    target: { kind: 'local' },
    activeAgent: 'claude',
    transportEnabled: true,
    queuedCards
  })
  onControl(harnessSwitch)
  return (
    <TooltipProvider>
      <NativeChatComposerPermissionPicker
        surface={noopSurface}
        snapshot={snapshot}
        agent="claude"
        harnessSwitch={harnessSwitch}
      />
    </TooltipProvider>
  )
}

it('shows Ask for a pending Codex switch from Full access Claude, supports per-destination opt-in, and locks while queued', async () => {
  const latest: { current: NativeChatHarnessSwitchControl | null } = { current: null }
  const view = render(<Harness onControl={(control) => (latest.current = control)} />)

  // Before switching, shows Claude's Full access mode.
  const initialButton = screen.getByRole('button')
  expect(initialButton.getAttribute('aria-label')).toContain('Full access')

  // Pick Codex: button must show Ask (not Full access).
  await act(async () => {
    await latest.current?.switchTo('codex', { model: 'gpt-6.2-sol' })
  })
  const pendingButton = screen.getByRole('button')
  expect(pendingButton.getAttribute('aria-label')).toContain('Ask')
  expect(pendingButton.getAttribute('aria-label')).not.toContain('Full access')

  // Open menu and opt into Full access for Codex.
  fireEvent.keyDown(pendingButton, { key: 'ArrowDown' })
  const fullAccessItem = await screen.findByRole('menuitemradio', { name: 'Full access' })
  fireEvent.click(fullAccessItem)

  expect(latest.current?.targetSelection?.permissionMode).toBe('full-access')
  expect(screen.getByRole('button').getAttribute('aria-label')).toContain('Full access')

  // Re-picking a different model on Codex preserves the Full access opt-in.
  await act(async () => {
    await latest.current?.switchTo('codex', { model: 'gpt-6.1-terra' })
  })
  expect(latest.current?.targetSelection?.permissionMode).toBe('full-access')
  expect(screen.getByRole('button').getAttribute('aria-label')).toContain('Full access')

  // Picking a third harness (OpenCode) drops permissionMode so opt-in stays per destination.
  await act(async () => {
    await latest.current?.switchTo('opencode', { model: 'default' })
  })
  expect(latest.current?.targetSelection?.permissionMode).toBeUndefined()
  expect(screen.getByRole('button').getAttribute('aria-label')).toContain('Ask')
  expect(screen.getByRole('button').getAttribute('aria-label')).not.toContain('Full access')

  // Switching back to Claude clears the pick and shows Claude's original Full access mode.
  await act(async () => {
    await latest.current?.switchTo('claude')
  })
  expect(latest.current?.pendingSwitch).toBeNull()
  expect(screen.getByRole('button').getAttribute('aria-label')).toContain('Full access')

  // Pick Codex again while a queued switch card to Codex is waiting: button must be disabled.
  await act(async () => {
    await latest.current?.switchTo('codex', { model: 'gpt-6.2-sol' })
  })
  const queuedCard: QueuedMessageCard = {
    messageId: 'q-1',
    position: 0,
    text: 'run on codex',
    state: 'waiting',
    hold: 'turn',
    resumeEligible: true,
    switchesTo: 'codex',
    targetsOtherAgent: true
  }
  view.rerender(
    <Harness queuedCards={[queuedCard]} onControl={(control) => (latest.current = control)} />
  )
  expect(screen.getByRole('button').hasAttribute('disabled')).toBe(true)
})
