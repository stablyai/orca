// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { useAppStore } from '@/store'
import type { Tab } from '../../../../../../shared/workspace-layout/tab-groups/tab-types'
import { EMPTY_STRUCTURED_AGENT_SESSION } from '../../../../../../shared/agent-session/view/live-read/structured-agent-session-reducer'
import type { ConfirmationDialogContextValue } from '@/components/dismiss/confirmation/confirmation-dialog-context'
import {
  NativeChatViewTabContext,
  releaseNativeChatViewTabs,
  type NativeChatViewTab
} from '../../pane/ownership/native-chat-view-memory'
import { useNativeChatRewind, type RewindInput } from './use-native-chat-rewind'
import type { StructuredAgentSessionWriteOutcome } from '../../session/structured/writes/use-structured-agent-session-mutate'
import type { AgentSessionRewindResult } from '../../../../../../shared/agent-session/lifecycle/rewind/agent-session-rewind'
import { readNativeChatComposerDraft } from '../../drafts/native-chat-composer-draft-store'
import { clearNativeChatComposerDraftsForTests } from '../../drafts/native-chat-draft-reset'
import { promptSkillRefs } from '../../composer/editor/native-chat-prompt-document'

const TAB = { tabId: 'tab-1', worktreeId: 'wt-1' }

function setTabs(ids: readonly string[]): void {
  useAppStore.setState({
    unifiedTabsByWorktree: {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these checks read only a tab's id.
      [TAB.worktreeId]: ids.map((id) => ({ id }) as Tab)
    }
  })
}

const inTab = ({ children }: { children: ReactNode }) => (
  <NativeChatViewTabContext value={TAB}>{children}</NativeChatViewTabContext>
)

beforeEach(() => setTabs([TAB.tabId]))
afterEach(() => {
  cleanup()
  releaseNativeChatViewTabs([TAB.tabId])
})

it('a chat released mid-rewind keeps refusing sends until the rewound conversation loads', async () => {
  const sent = Promise.withResolvers<StructuredAgentSessionWriteOutcome<AgentSessionRewindResult>>()
  const input = {
    sessionId: 'session',
    capturePresentation: () => () => true,
    state: {
      ...EMPTY_STRUCTURED_AGENT_SESSION,
      epoch: 'e1',
      fence: 1,
      status: 'ready' as const,
      items: [
        {
          itemId: 'user-1',
          revision: 1,
          sequence: 1,
          observedAt: 1,
          body: { kind: 'message' as const, role: 'user' as const, blocks: [] }
        }
      ]
    },
    support: { supported: true as const },
    blocked: false,
    send: () => sent.promise
  }
  const first = renderHook(() => useNativeChatRewind(input), { wrapper: inTab })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the rewind only awaits the confirm's answer.
  const confirm = (() => Promise.resolve(true)) as unknown as ConfirmationDialogContextValue
  await act(async () => {
    void first.result.current.request('user-1', confirm)
    for (let tick = 0; tick < 5; tick++) {
      await Promise.resolve()
    }
  })
  expect(first.result.current.admitsSend()).toBe(false)
  first.unmount()
  // Remounted before history arrived: no epoch yet.
  const cold = { ...input, state: { ...input.state, epoch: null } }
  const again = renderHook(() => useNativeChatRewind(cold), { wrapper: inTab })
  expect(again.result.current.admitsSend()).toBe(false)
  await act(async () => {
    sent.resolve({ kind: 'done', value: { itemId: 'user-1', epoch: 'e2', sequence: 5 } })
    for (let tick = 0; tick < 5; tick++) {
      await Promise.resolve()
    }
  })
  expect(again.result.current.admitsSend()).toBe(false)
  // The rewound conversation loads; a later remount before history arrives holds nothing.
  again.unmount()
  const loaded = renderHook(
    () => useNativeChatRewind({ ...input, state: { ...input.state, epoch: 'e2' } }),
    { wrapper: inTab }
  )
  expect(loaded.result.current.admitsSend()).toBe(true)
  loaded.unmount()
  const later = renderHook(() => useNativeChatRewind(cold), { wrapper: inTab })
  expect(later.result.current.admitsSend()).toBe(true)
})

it("a rewind reply landing after the tab moved to another conversation never blocks that conversation's sends", async () => {
  const sent = Promise.withResolvers<StructuredAgentSessionWriteOutcome<AgentSessionRewindResult>>()
  const showing = (conversation: string) =>
    function InConversation({ children }: { children: ReactNode }) {
      return (
        <NativeChatViewTabContext value={{ ...TAB, conversation }}>
          {children}
        </NativeChatViewTabContext>
      )
    }
  const state = {
    ...EMPTY_STRUCTURED_AGENT_SESSION,
    epoch: 'e1',
    fence: 1,
    status: 'ready' as const,
    items: [
      {
        itemId: 'user-1',
        revision: 1,
        sequence: 1,
        observedAt: 1,
        body: { kind: 'message' as const, role: 'user' as const, blocks: [] }
      }
    ]
  }
  const input = {
    sessionId: 'session-a',
    capturePresentation: () => () => true,
    state,
    support: { supported: true as const },
    blocked: false,
    send: () => sent.promise
  }
  const first = renderHook(() => useNativeChatRewind(input), { wrapper: showing('claude:a') })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the rewind only awaits the confirm's answer.
  const confirm = (() => Promise.resolve(true)) as unknown as ConfirmationDialogContextValue
  await act(async () => {
    void first.result.current.request('user-1', confirm)
    for (let tick = 0; tick < 5; tick++) {
      await Promise.resolve()
    }
  })
  first.unmount()
  const other = renderHook(() => useNativeChatRewind({ ...input, sessionId: 'session-b' }), {
    wrapper: showing('claude:b')
  })
  await act(async () => {
    sent.resolve({ kind: 'done', value: { itemId: 'user-1', epoch: 'e2', sequence: 5 } })
    for (let tick = 0; tick < 5; tick++) {
      await Promise.resolve()
    }
  })
  expect(other.result.current.admitsSend()).toBe(true)
})

// One mounted slot shows chat after chat: the window's chat surface swaps tab and session without remounting.
describe('a reused chat slot', () => {
  const TAB_IDS = ['slot-0', 'slot-a', 'slot-b']
  const tabOf = (tabId: string): NativeChatViewTab => ({
    tabId,
    worktreeId: TAB.worktreeId,
    conversation: `claude:${tabId}`
  })
  const tabs = { home: tabOf('slot-0'), a: tabOf('slot-a'), b: tabOf('slot-b') }
  const stateAt = (epoch: string | null) => ({
    ...EMPTY_STRUCTURED_AGENT_SESSION,
    epoch,
    fence: 1,
    status: 'ready' as const,
    items: [
      {
        itemId: 'user-1',
        revision: 1,
        sequence: 1,
        observedAt: 1,
        body: { kind: 'message' as const, role: 'user' as const, blocks: [] }
      }
    ]
  })
  const chat = (
    sessionId: string,
    epoch: string | null,
    send: RewindInput['send'] = () => new Promise(() => {})
  ): RewindInput => ({
    sessionId,
    capturePresentation: () => () => true,
    state: stateAt(epoch),
    support: { supported: true as const },
    blocked: false,
    send
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the rewind only awaits the confirm's answer.
  const confirm = (() => Promise.resolve(true)) as unknown as ConfirmationDialogContextValue
  const settle = () =>
    act(async () => {
      for (let tick = 0; tick < 5; tick++) {
        await Promise.resolve()
      }
    })
  function mountSlot(tab: NativeChatViewTab, input: RewindInput) {
    let shown = { tab, input }
    const hook = renderHook(() => useNativeChatRewind(shown.input), {
      wrapper: ({ children }) => (
        <NativeChatViewTabContext value={shown.tab}>{children}</NativeChatViewTabContext>
      )
    })
    return {
      show: (nextTab: NativeChatViewTab, nextInput: RewindInput) => {
        shown = { tab: nextTab, input: nextInput }
        hook.rerender()
      },
      get rewind() {
        return hook.result.current
      }
    }
  }
  const open: PromiseWithResolvers<StructuredAgentSessionWriteOutcome<AgentSessionRewindResult>>[] =
    []
  const rewindA = () => {
    const sent =
      Promise.withResolvers<StructuredAgentSessionWriteOutcome<AgentSessionRewindResult>>()
    open.push(sent)
    return sent
  }

  beforeEach(() => setTabs(TAB_IDS))
  afterEach(async () => {
    // Settled before unmount, so no rewind is left waiting out its reply deadline.
    await act(async () => {
      open.splice(0).forEach((sent) => sent.resolve({ kind: 'dropped' }))
    })
    cleanup()
    releaseNativeChatViewTabs(TAB_IDS)
  })

  it('holds only the chat it rewinds when the reply lands before the reset', async () => {
    const sent = rewindA()
    const slot = mountSlot(tabs.home, chat('session-0', 'e1'))
    slot.show(
      tabs.a,
      chat('session-a', 'e1', () => sent.promise)
    )
    void slot.rewind.request('user-1', confirm)
    await settle()
    expect(slot.rewind.pending).toBe(true)
    sent.resolve({ kind: 'done', value: { itemId: 'user-1', epoch: 'e2' } })
    await settle()
    expect(slot.rewind.admitsSend()).toBe(false)

    slot.show(tabs.home, chat('session-0', 'e1'))
    expect(slot.rewind.pending).toBe(false)
    expect(slot.rewind.admitsSend()).toBe(true)
    slot.show(tabs.b, chat('session-b', 'e1'))
    expect(slot.rewind.admitsSend()).toBe(true)

    // Back before the reset arrives it still holds; the reset frees it.
    slot.show(tabs.a, chat('session-a', 'e1'))
    expect(slot.rewind.admitsSend()).toBe(false)
    slot.show(tabs.a, chat('session-a', 'e2'))
    await settle()
    expect(slot.rewind.pending).toBe(false)
    expect(slot.rewind.admitsSend()).toBe(true)
    slot.show(tabs.home, chat('session-0', 'e1'))
    expect(slot.rewind.admitsSend()).toBe(true)
  })

  it('frees the chat when the reset lands before the reply', async () => {
    const sent = rewindA()
    const slot = mountSlot(tabs.home, chat('session-0', 'e1'))
    slot.show(
      tabs.a,
      chat('session-a', 'e1', () => sent.promise)
    )
    void slot.rewind.request('user-1', confirm)
    await settle()
    expect(slot.rewind.pending).toBe(true)
    expect(slot.rewind.admitsSend()).toBe(false)
    slot.show(
      tabs.a,
      chat('session-a', 'e2', () => sent.promise)
    )
    sent.resolve({ kind: 'done', value: { itemId: 'user-1', epoch: 'e2' } })
    await settle()
    expect(slot.rewind.pending).toBe(false)
    expect(slot.rewind.admitsSend()).toBe(true)
    slot.show(tabs.home, chat('session-0', 'e1'))
    expect(slot.rewind.admitsSend()).toBe(true)
  })

  it('keeps holding a chat whose rewind succeeded offscreen until its reset lands', async () => {
    const sent = rewindA()
    const slot = mountSlot(tabs.home, chat('session-0', 'e1'))
    slot.show(
      tabs.a,
      chat('session-a', 'e1', () => sent.promise)
    )
    void slot.rewind.request('user-1', confirm)
    await settle()
    slot.show(tabs.b, chat('session-b', 'e1'))
    sent.resolve({ kind: 'done', value: { itemId: 'user-1', epoch: 'e2' } })
    await settle()
    expect(slot.rewind.admitsSend()).toBe(true)

    for (const epoch of ['e1', null]) {
      slot.show(tabs.a, chat('session-a', epoch))
      await settle()
      expect(slot.rewind.pending).toBe(true)
      expect(slot.rewind.admitsSend()).toBe(false)
      slot.show(tabs.b, chat('session-b', 'e1'))
      expect(slot.rewind.admitsSend()).toBe(true)
    }
    slot.show(tabs.a, chat('session-a', 'e2'))
    await settle()
    expect(slot.rewind.admitsSend()).toBe(true)
  })

  it("keeps one host's chat held while another host's chat shares its session id", async () => {
    const sent = rewindA()
    const onHost = (host: string, epoch: string | null) => ({
      ...chat('session-s', epoch, () => sent.promise),
      conversationKey: `${host}:session-s`
    })
    const slot = mountSlot(tabs.a, onHost('host-1', 'a1'))
    void slot.rewind.request('user-1', confirm)
    await settle()
    slot.show(tabs.b, onHost('host-2', 'b1'))
    sent.resolve({ kind: 'done', value: { itemId: 'user-1', epoch: 'a2' } })
    await settle()
    expect(slot.rewind.admitsSend()).toBe(true)

    for (const epoch of ['a1', null]) {
      slot.show(tabs.a, onHost('host-1', epoch))
      await settle()
      expect(slot.rewind.admitsSend()).toBe(false)
      slot.show(tabs.b, onHost('host-2', 'b1'))
      expect(slot.rewind.admitsSend()).toBe(true)
    }
    slot.show(tabs.a, onHost('host-1', 'a2'))
    await settle()
    expect(slot.rewind.admitsSend()).toBe(true)
  })

  it('frees a chat left mid-rewind once it returns after the reset, and never holds the others', async () => {
    const sent = rewindA()
    const slot = mountSlot(tabs.home, chat('session-0', 'e1'))
    slot.show(
      tabs.a,
      chat('session-a', 'e1', () => sent.promise)
    )
    void slot.rewind.request('user-1', confirm)
    await settle()
    expect(slot.rewind.pending).toBe(true)

    slot.show(tabs.home, chat('session-0', 'e1'))
    expect(slot.rewind.pending).toBe(false)
    expect(slot.rewind.admitsSend()).toBe(true)
    slot.show(tabs.b, chat('session-b', null))
    expect(slot.rewind.admitsSend()).toBe(true)
    sent.resolve({ kind: 'done', value: { itemId: 'user-1', epoch: 'e2' } })
    await settle()
    expect(slot.rewind.admitsSend()).toBe(true)

    slot.show(tabs.a, chat('session-a', 'e2'))
    await settle()
    expect(slot.rewind.pending).toBe(false)
    expect(slot.rewind.admitsSend()).toBe(true)
    slot.show(tabs.home, chat('session-0', 'e1'))
    expect(slot.rewind.admitsSend()).toBe(true)
  })
})

it('a rewound message returns to the composer with the skills it was sent with', async () => {
  localStorage.clear()
  clearNativeChatComposerDraftsForTests()
  const skills = [{ name: 'lint', path: '/skills/lint/SKILL.md' }]
  const input: RewindInput = {
    sessionId: 'session-skills',
    composerScopeKey: 'agent-session:session-skills',
    capturePresentation: () => () => true,
    state: {
      ...EMPTY_STRUCTURED_AGENT_SESSION,
      epoch: 'e1',
      fence: 1,
      status: 'ready',
      items: [
        {
          itemId: 'user-1',
          revision: 1,
          sequence: 1,
          observedAt: 1,
          body: {
            kind: 'message',
            role: 'user',
            blocks: [{ type: 'text', text: '$lint the changed files' }],
            skills
          }
        }
      ]
    },
    support: { supported: true },
    blocked: false,
    send: () =>
      Promise.resolve({ kind: 'done', value: { itemId: 'user-1', epoch: 'e2', sequence: 5 } })
  }
  const { result } = renderHook(() => useNativeChatRewind(input), { wrapper: inTab })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the rewind only awaits the confirm's answer.
  const confirm = (() => Promise.resolve(true)) as unknown as ConfirmationDialogContextValue
  await act(() => result.current.request('user-1', confirm))
  const draft = readNativeChatComposerDraft('agent-session:session-skills')
  expect(draft.text).toBe('$lint the changed files')
  expect(promptSkillRefs(draft.document)).toEqual(skills)
})
