// @vitest-environment happy-dom
import { cleanup, renderHook } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import type { Tab } from '#shared/workspace-layout/tab-groups/tab-types'
import {
  NativeChatViewTabContext,
  releaseNativeChatViewTabs
} from '../../pane/ownership/native-chat-view-memory'
import {
  readNativeChatComposerDraft,
  updateNativeChatComposerDraft
} from '@/store/native-chat/drafts/native-chat-composer-draft-store'
import { startQueuedEditLease } from '#shared/native-chat/input/queued-messages/queued-message-edit-lease'
import { agentSessionSendBodyFingerprint } from '#shared/agent-session/requests/structured-agent-session-send-mutation'
import { structuredAgentSessionDraftScopeKey } from '@/store/native-chat/drafts/native-chat-draft-scope'
import { withNativeChatReplyContext } from '@/store/native-chat/replies/native-chat-reply-quote'
import {
  createNativeChatQueuedEditDraft,
  handBackNativeChatQueuedEdit
} from './native-chat-queued-edit-draft'
import {
  useKeptNativeChatQueuedEdit,
  useNativeChatQueuedEditLifetime,
  type NativeChatQueuedEditSession
} from './native-chat-queued-edit-session'

const TAB = { tabId: 'tab-1', worktreeId: 'wt-1' }
const inTab = ({ children }: { children: ReactNode }) => (
  <NativeChatViewTabContext value={TAB}>{children}</NativeChatViewTabContext>
)
const setTabs = (ids: readonly string[]) =>
  useAppStore.setState({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these checks read only a tab's id.
    unifiedTabsByWorktree: { [TAB.worktreeId]: ids.map((id) => ({ id }) as Tab) }
  })

beforeEach(() => setTabs([TAB.tabId]))
afterEach(() => {
  cleanup()
  releaseNativeChatViewTabs([TAB.tabId])
})

it('a chat released mid-edit keeps the edit open for its next view, and the tab closing hands it back', () => {
  const close = vi.fn((edit?: NativeChatQueuedEditSession | null) => void edit)
  const view = () =>
    renderHook(
      () => {
        const kept = useKeptNativeChatQueuedEdit()
        useNativeChatQueuedEditLifetime({
          scope: 'scope',
          shownScope: undefined,
          active: kept.activeRef,
          reopen: kept.reopenRef,
          close,
          render: () => {}
        })
        return kept
      },
      { wrapper: inTab }
    )
  const body = {
    kind: 'message' as const,
    role: 'user' as const,
    blocks: [{ type: 'text' as const, text: 'draft' }]
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the hand-back reads the draft fields, scope, cards and lease only.
  const edit = {
    ...createNativeChatQueuedEditDraft(body, 'chat-draft'),
    scope: 'scope',
    uncertain: false,
    view: { cards: [] },
    lease: { end: () => {} }
  } as unknown as NativeChatQueuedEditSession
  const first = view()
  first.result.current.activeRef.current = edit
  first.unmount()
  expect(close).not.toHaveBeenCalled()
  const again = view()
  expect(again.result.current.activeRef.current).toBe(edit)
  again.unmount()
  setTabs([])
  releaseNativeChatViewTabs([TAB.tabId])
  expect(close).toHaveBeenCalledWith(edit, undefined)
})

it('an edit left in a released chat is handed back on reload, and kept when its tab moves workspace', () => {
  const close = vi.fn((edit?: NativeChatQueuedEditSession | null) => void edit)
  const mount = (tab: { tabId: string; worktreeId: string }) =>
    renderHook(
      () => {
        const kept = useKeptNativeChatQueuedEdit()
        useNativeChatQueuedEditLifetime({
          scope: 'scope',
          shownScope: undefined,
          active: kept.activeRef,
          reopen: kept.reopenRef,
          close,
          render: () => {}
        })
        return kept
      },
      {
        wrapper: ({ children }: { children: ReactNode }) => (
          <NativeChatViewTabContext value={tab}>{children}</NativeChatViewTabContext>
        )
      }
    )
  const body = {
    kind: 'message' as const,
    role: 'user' as const,
    blocks: [{ type: 'text' as const, text: 'draft' }]
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the hand-back reads the draft fields, scope, cards and lease only.
  const edit = {
    ...createNativeChatQueuedEditDraft(body, 'chat-draft'),
    scope: 'scope',
    uncertain: false,
    view: { cards: [] },
    lease: { end: () => {} }
  } as unknown as NativeChatQueuedEditSession
  const first = mount(TAB)
  first.result.current.activeRef.current = edit
  // The tab moves to another workspace, as a rename does, and its old view unmounts.
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these checks read only a tab's id.
  useAppStore.setState({ unifiedTabsByWorktree: { 'wt-2': [{ id: TAB.tabId } as Tab] } })
  first.unmount()
  expect(close).not.toHaveBeenCalled()
  window.dispatchEvent(new Event('pagehide'))
  expect(close).toHaveBeenCalledWith(edit, undefined)
})

it.each([
  ['goes once the chat box has its changed text stored', 'Do NOT touch the old tests', true, 1],
  ['stays queued when that text could not be stored', 'Do NOT touch the old tests', false, 0],
  ['stays queued when only blank text is left', ' \n', true, 0]
])('the message of an unsaved edit %s', (name, typed, storable, removals) => {
  const body = {
    kind: 'message' as const,
    role: 'user' as const,
    blocks: [{ type: 'text' as const, text: 'Delete the old tests' }]
  }
  const destination = `chat-draft ${name}`
  const remove = vi.fn(async () => {})
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: winding an edit up reads only these fields.
  const edit = {
    ...createNativeChatQueuedEditDraft(body, destination),
    scope: 'scope',
    sessionId: 'session',
    messageId: 'queued',
    baseFingerprint: agentSessionSendBodyFingerprint('session', body),
    view: {
      messages: [{ messageId: 'queued', position: 0, body, state: 'waiting' }],
      cards: [{ messageId: 'queued' }],
      submissions: []
    },
    remove
  } as unknown as NativeChatQueuedEditSession
  updateNativeChatComposerDraft(edit.scopeKey, { text: typed }, 'immediate')
  const full = vi.spyOn(localStorage, 'setItem').mockImplementation(() => {
    if (!storable) {
      throw new DOMException('full', 'QuotaExceededError')
    }
  })
  const close = vi.fn()
  const { unmount } = renderHook(() =>
    useNativeChatQueuedEditLifetime({
      scope: 'scope',
      shownScope: undefined,
      active: { current: edit },
      reopen: { current: null },
      close,
      render: () => {}
    })
  )
  unmount()
  full.mockRestore()
  expect(readNativeChatComposerDraft(destination).text).toBe(typed.trim())
  expect(remove).toHaveBeenCalledTimes(removals)
  if (removals > 0) {
    expect(remove).toHaveBeenCalledWith(edit.baseFingerprint)
  }
  // The queue may have the message again only after its removal has settled.
  expect(close).toHaveBeenCalledWith(edit, removals ? expect.any(Promise) : undefined)
})

it.each([
  ['goes when the host still has the text it began on', 'held', ['acquire', 'remove', 'release']],
  ['stays when another device changed it since', 'changed', ['acquire', 'release']]
] as const)('the message of an edit left in a released chat %s', async (_, answer, expected) => {
  const body = {
    kind: 'message' as const,
    role: 'user' as const,
    blocks: [{ type: 'text' as const, text: 'Delete the old tests' }]
  }
  const baseFingerprint = agentSessionSendBodyFingerprint('session', body)
  const held = {
    status: 'held' as const,
    fingerprint: baseFingerprint,
    leaseDurationMs: 120_000,
    remainingMs: 120_000
  }
  const calls: string[] = []
  const released = Promise.withResolvers<void>()
  let closing = false
  const lease = startQueuedEditLease({
    sessionId: 'session',
    messageId: 'queued',
    editId: 'edit',
    expectedBodyFingerprint: baseFingerprint,
    onLost: () => {},
    request: async ({ action }) => {
      if (!closing) {
        return held
      }
      calls.push(action)
      if (action === 'release') {
        released.resolve()
        return { status: 'released' }
      }
      return answer === 'held' ? held : { status: answer }
    }
  })
  await lease.acquired
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: winding an edit up reads only these fields.
  const edit = {
    ...createNativeChatQueuedEditDraft(body, `released-${answer}`),
    scope: 'scope',
    sessionId: 'session',
    messageId: 'queued',
    baseFingerprint,
    view: {
      messages: [{ messageId: 'queued', position: 0, body, state: 'waiting' }],
      cards: [{ messageId: 'queued' }],
      submissions: []
    },
    lease,
    remove: async (fp?: string) => void calls.push(fp === baseFingerprint ? 'remove' : 'wrong')
  } as unknown as NativeChatQueuedEditSession
  updateNativeChatComposerDraft(edit.scopeKey, { text: 'Do NOT touch the old tests' }, 'immediate')
  const { unmount } = renderHook(
    () =>
      useNativeChatQueuedEditLifetime({
        scope: 'scope',
        shownScope: undefined,
        active: { current: edit },
        reopen: { current: null },
        close: (closed, after) => closed?.lease.end(after),
        render: () => {}
      }),
    { wrapper: inTab }
  )
  unmount()
  closing = true
  setTabs([])
  releaseNativeChatViewTabs([TAB.tabId])
  await released.promise
  expect(calls).toEqual(expected)
  expect(readNativeChatComposerDraft(edit.destination).text).toBe('Do NOT touch the old tests')
})

it('the message of an unsaved edit goes only once its reply quote outlives a crash', () => {
  const reply = { id: 'r', messageId: '', author: 'agent' as const, excerpt: 'Which tests?' }
  const body = {
    kind: 'message' as const,
    role: 'user' as const,
    blocks: [
      {
        type: 'text' as const,
        text: withNativeChatReplyContext('The old ones', reply, 'the agent')
      }
    ]
  }
  const edit = createNativeChatQueuedEditDraft(body, structuredAgentSessionDraftScopeKey('quoted'))
  updateNativeChatComposerDraft(edit.scopeKey, { text: 'The new ones' }, 'immediate')
  expect(handBackNativeChatQueuedEdit(edit, { replaces: true }).stored).toBe(true)
  const journal = Object.values({ ...localStorage }).join()
  expect(journal).toContain('The new ones')
  expect(journal).toContain('Which tests?')
})
