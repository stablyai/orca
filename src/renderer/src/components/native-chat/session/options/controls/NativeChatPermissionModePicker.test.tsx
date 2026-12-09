// @vitest-environment happy-dom
import { useEffect } from 'react'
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
  agent = 'claude',
  snapshot = FULL_ACCESS_CLAUDE_SNAPSHOT,
  queuedCards,
  transportEnabled = true,
  controlRef
}: {
  agent?: string
  snapshot?: readonly SessionOptionDescriptor[]
  queuedCards?: readonly QueuedMessageCard[]
  transportEnabled?: boolean
  controlRef?: { current: NativeChatHarnessSwitchControl | null }
}) {
  const harnessSwitch = useNativeChatHarnessSwitch({
    sessionId: 'session-perm-sync',
    target: { kind: 'local' },
    activeAgent: agent,
    transportEnabled,
    queuedCards
  })
  useEffect(() => {
    if (controlRef) {
      controlRef.current = harnessSwitch
    }
  }, [controlRef, harnessSwitch])
  return (
    <TooltipProvider>
      <NativeChatComposerPermissionPicker
        surface={noopSurface}
        snapshot={snapshot}
        agent={agent}
        harnessSwitch={harnessSwitch}
      />
    </TooltipProvider>
  )
}

it('shows Ask for a pending Codex switch from Full access Claude, supports per-destination opt-in, and locks while queued', async () => {
  const latest: { current: NativeChatHarnessSwitchControl | null } = { current: null }
  const view = render(<Harness controlRef={latest} />)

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
  view.rerender(<Harness queuedCards={[queuedCard]} controlRef={latest} />)
  expect(screen.getByRole('button').hasAttribute('disabled')).toBe(true)
})

it('shows the queued card explicit Full access mode even after switching draft to another agent and back', async () => {
  const latest: { current: NativeChatHarnessSwitchControl | null } = { current: null }
  const view = render(<Harness controlRef={latest} />)

  await act(async () => {
    await latest.current?.switchTo('codex')
  })
  await act(async () => {
    latest.current?.setPendingPermissionMode?.('full-access')
  })
  expect(latest.current?.targetSelection?.permissionMode).toBe('full-access')

  const queuedCard: QueuedMessageCard = {
    messageId: 'q-full',
    position: 0,
    text: 'run with explicit full access',
    state: 'waiting',
    hold: 'turn',
    resumeEligible: true,
    switchesTo: 'codex',
    switchesToPermissionMode: 'full-access',
    targetsOtherAgent: true
  }
  view.rerender(<Harness queuedCards={[queuedCard]} controlRef={latest} />)

  // Picking a different agent (OpenCode) remains editable for the next message and clears draft opt-in.
  await act(async () => {
    await latest.current?.switchTo('opencode')
  })
  expect(screen.getByRole('button').hasAttribute('disabled')).toBe(false)
  expect(screen.getByRole('button').getAttribute('aria-label')).toContain('Ask')

  // Re-picking Codex locks onto the queued card's explicit Full access, not the cleared draft.
  await act(async () => {
    await latest.current?.switchTo('codex')
  })
  expect(latest.current?.pickedTargetSelection?.permissionMode).toBeUndefined()
  const button = screen.getByRole('button')
  expect(button.hasAttribute('disabled')).toBe(true)
  expect(button.getAttribute('aria-label')).toContain('Full access')
})

it('shows a disabled Ask button for a queued default-Ask switch when no local pending draft exists', () => {
  const queuedCard: QueuedMessageCard = {
    messageId: 'q-ask',
    position: 0,
    text: 'run on codex with default Ask',
    state: 'waiting',
    hold: 'turn',
    resumeEligible: true,
    switchesTo: 'codex',
    targetsOtherAgent: true
  }
  render(<Harness queuedCards={[queuedCard]} />)

  const button = screen.getByRole('button')
  expect(button.hasAttribute('disabled')).toBe(true)
  expect(button.getAttribute('aria-label')).toContain('Ask for approval')
  expect(button.getAttribute('aria-label')).not.toContain('Full access')
})

it('hides the picker while a permissioned chat descriptor is still loading, but still renders Ask when switching from Pi', async () => {
  const latest: { current: NativeChatHarnessSwitchControl | null } = { current: null }
  const view = render(<Harness controlRef={latest} />)

  await act(async () => {
    await latest.current?.switchTo('codex')
  })
  await act(async () => {
    latest.current?.setPendingPermissionMode?.('full-access')
  })
  expect(latest.current?.targetSelection?.permissionMode).toBe('full-access')

  // Claude supports permission modes, so an empty snapshot means options are still loading: do not flash Ask.
  view.rerender(<Harness snapshot={[]} controlRef={latest} />)
  expect(screen.queryByRole('button')).toBeNull()

  // Pi has no permission modes of its own, so descriptor will never arrive; switching to Codex still shows Ask.
  cleanup()
  const piLatest: { current: NativeChatHarnessSwitchControl | null } = { current: null }
  render(<Harness agent="pi" snapshot={[]} controlRef={piLatest} />)
  await act(async () => {
    await piLatest.current?.switchTo('codex')
  })
  const piButton = screen.getByRole('button')
  expect(piButton.getAttribute('aria-label')).toContain('Ask for approval')
})

it('preserves draft Full access when an older host omits targetPermissionMode, while letting a new host explicit null override the draft', async () => {
  const latest: { current: NativeChatHarnessSwitchControl | null } = { current: null }
  const view = render(<Harness controlRef={latest} />)

  await act(async () => {
    await latest.current?.switchTo('codex')
  })
  await act(async () => {
    latest.current?.setPendingPermissionMode?.('full-access')
  })
  expect(latest.current?.pickedTargetSelection?.permissionMode).toBe('full-access')

  // Older host omits targetPermissionMode (switchesToPermissionMode is undefined): keep draft Full access.
  const olderHostCard: QueuedMessageCard = {
    messageId: 'q-older',
    position: 0,
    text: 'run on codex from older host',
    state: 'waiting',
    hold: 'turn',
    resumeEligible: true,
    switchesTo: 'codex',
    targetsOtherAgent: true
  }
  view.rerender(<Harness queuedCards={[olderHostCard]} controlRef={latest} />)
  const olderButton = screen.getByRole('button')
  expect(olderButton.hasAttribute('disabled')).toBe(true)
  expect(olderButton.getAttribute('aria-label')).toContain('Full access')
  expect(olderButton.getAttribute('aria-label')).not.toContain('Ask')

  // New host sends explicit null (default Ask): authoritative over local Full access draft.
  const newHostDefaultCard: QueuedMessageCard = {
    ...olderHostCard,
    messageId: 'q-new-default',
    switchesToPermissionMode: null
  }
  view.rerender(<Harness queuedCards={[newHostDefaultCard]} controlRef={latest} />)
  const newDefaultButton = screen.getByRole('button')
  expect(newDefaultButton.hasAttribute('disabled')).toBe(true)
  expect(newDefaultButton.getAttribute('aria-label')).toContain('Ask for approval')
  expect(newDefaultButton.getAttribute('aria-label')).not.toContain('Full access')
})

it('uses the post-queue baseline mode when resolving a pending switch to a different agent', async () => {
  const latest: { current: NativeChatHarnessSwitchControl | null } = { current: null }
  const view = render(<Harness controlRef={latest} />)

  // Pick OpenCode with explicit Full access while chat is in Full access.
  await act(async () => {
    await latest.current?.switchTo('opencode')
  })
  await act(async () => {
    latest.current?.setPendingPermissionMode?.('full-access')
  })
  expect(latest.current?.pickedTargetSelection?.permissionMode).toBe('full-access')

  // A queued Codex switch with default Ask (null) will commit first, leaving the chat in Ask.
  const queuedCodexAsk: QueuedMessageCard = {
    messageId: 'q-codex-ask',
    position: 0,
    text: 'run on codex in Ask',
    state: 'waiting',
    hold: 'turn',
    resumeEligible: true,
    switchesTo: 'codex',
    switchesToPermissionMode: null,
    targetsOtherAgent: true
  }
  view.rerender(<Harness queuedCards={[queuedCodexAsk]} controlRef={latest} />)

  const button = screen.getByRole('button')
  expect(button.getAttribute('aria-label')).toContain('Ask for approval')
  expect(button.getAttribute('aria-label')).not.toContain('Full access')

  fireEvent.keyDown(button, { key: 'ArrowDown' })
  await screen.findByRole('menuitemradio', { name: 'Ask for approval' })
  expect(screen.queryByRole('menuitemradio', { name: 'Full access' })).toBeNull()
})

it('disables the pending permission picker button when transport is disabled', async () => {
  const latest: { current: NativeChatHarnessSwitchControl | null } = { current: null }
  const view = render(<Harness controlRef={latest} />)

  await act(async () => {
    await latest.current?.switchTo('codex')
  })
  expect(screen.getByRole('button').hasAttribute('disabled')).toBe(false)

  view.rerender(<Harness transportEnabled={false} controlRef={latest} />)
  expect(latest.current?.setPendingPermissionMode).toBeUndefined()
  expect(screen.getByRole('button').hasAttribute('disabled')).toBe(true)
})
