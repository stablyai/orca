// Back must not consume an item return or exit the workspace with a live Memory draft.
import { createElement, useState } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import { BotDraftBackContext, useMemoryDrafts } from '../../bots/settings/use-bot-draft-back'
import { createPageBackConsumers } from '../../mobile-web-shell/bridge/page-lifecycle/page-back-consumers'
import { RouteShownContext } from '../../navigation/route-shown'
import { mountFixture } from '../../test-support/mount-fixture'
import { useMobileSessionFileActions } from './use-mobile-session-file-actions'

vi.mock('react-native', () => ({
  Platform: { OS: 'android' },
  BackHandler: {
    addEventListener(_event: string, handler: () => boolean) {
      return { remove: shell.claim(handler) }
    }
  }
}))
vi.mock('../../components/sheets/ConfirmModal', () => ({ ConfirmModal: () => null }))
vi.mock('../../i18n/use-mobile-translation', () => ({
  useMobileTranslation: () => (_key: string, fallback: string) => fallback
}))
vi.mock('../../session/session-screen-handlers', () => ({
  useProvideSessionScreenHandlers() {}
}))
vi.mock('./use-mobile-file-tap-handlers', () => ({ useMobileFileTapHandlers: () => ({}) }))

const shell = createPageBackConsumers({
  publishClaim() {},
  onUnclaimed() {
    throw new Error('Back left the workspace')
  }
})
let renderer: ReactTestRenderer
let session: ReturnType<typeof useMobileSessionFileActions>
let memory: ReturnType<typeof useMemoryDrafts>
let saving: (busy: boolean) => void
let showEditor: (shown: boolean) => void

function Editor() {
  const [busy, setBusy] = useState(false)
  saving = setBusy
  memory = useMemoryDrafts(busy)
  return null
}

function mount(only: boolean) {
  const history: string[] = []
  const chat = { type: 'agent-session' as const, id: 'tab', sessionId: 'chat' }
  const scope = mountFixture<Parameters<typeof useMobileSessionFileActions>[0]>({
    route: {},
    screenLayout: { activePanel: null },
    connection: {},
    streams: {},
    tabState: {
      sessionTabs: [chat],
      activeSessionTabId: chat.id,
      activeSessionTabIdRef: { current: chat.id },
      tabSwitchSeqRef: { current: 0 }
    },
    selection: { activeSessionTab: chat, linkTabRef: { current: { pageId: null, onShow: null } } },
    tabSwitching: {},
    feedback: {},
    nativeChat: { nativeChatSendError: {} },
    tabReconciliation: {},
    terminalWebview: {},
    liveInput: {},
    terminalInput: {},
    dictationControls: { dictationLeaveHold: { holdsLeave: false } },
    markdownActions: {
      getDirtyMarkdownDrafts: () => [{ tabId: 'note', title: 'Notes', content: 'draft' }],
      requestLeaveSession: (pending) => {
        history.push(pending?.[0]?.content ?? 'session prompt')
      }
    }
  })
  function Session() {
    const [shown, setShown] = useState(true)
    showEditor = setShown
    session = useMobileSessionFileActions(scope)
    const provider = BotDraftBackContext.Provider
    const route = RouteShownContext.Provider
    const editor = createElement(route, { value: shown }, createElement(Editor))
    return createElement(provider, { value: session.botDraftBack }, editor)
  }
  act(() => {
    renderer = create(createElement(Session))
  })
  act(() => {
    const reopen = () => history.push('item')
    session.itemReturn.rememberItemChat(chat, { only, reopen })
    session.itemReturn.endDockedItemChats()
    memory.setQuickAdd('basil')
  })
  return history
}

afterEach(() => {
  act(() => renderer.unmount())
})

it.each([true, false])('guards Back after docking (Activity=%s)', (only) => {
  const history = mount(only)
  act(() => {
    session.handleBack()
  })
  expect(memory.guard.prompt).not.toBeNull()
  act(() => memory.guard.prompt!.props.onCancel())
  expect(memory.quickAdd).toBe('basil')
  expect(session.itemReturn.canReturnToItem).toBe(only)
  expect(history).toEqual([])

  // Android Back and the shell edge swipe dispatch to the same Back consumers.
  act(() => shell.press())
  act(() => {
    memory.guard.prompt!.props.onConfirm()
    memory.guard.prompt!.props.onCancel()
  })
  expect(memory.quickAdd).toBe('')
  expect(history).toEqual([])
  act(() => {
    session.handleBack()
  })
  expect(history).toEqual(only ? ['item'] : ['session prompt'])
  if (only) {
    const pop = () => history.push('pop')
    const leave = () => history.push('exit')
    session.closeActivityItem(pop, leave)
    expect(history).toEqual(['item', 'pop', 'draft'])
  }
})

it('returns to the Activity item while the canceled editor is still sliding away', () => {
  const history = mount(true)
  act(() => {
    session.handleBack()
  })
  expect(memory.guard.prompt).not.toBeNull()
  act(() => memory.guard.prompt!.props.onCancel())
  // PushLevels hides the outgoing editor before unmounting it.
  act(() => showEditor(false))
  expect(memory.quickAdd).toBe('basil')
  act(() => {
    session.handleBack()
  })
  expect(history).toEqual(['item'])
  expect(memory.guard.prompt).toBeNull()
})

it('protects Quick Add behind an edited fact and through a failed save', () => {
  const history = mount(true)
  const fact = { text: 'mint', line: 0, date: null, source: null }
  act(() => memory.setEditing({ fact, draft: 'thyme' }))
  act(() => saving(true))
  act(() => shell.press())
  expect(memory.guard.prompt).toBeNull()
  act(() => saving(false))
  act(() => {
    session.handleBack()
  })
  expect(memory.editing?.draft).toBe('thyme')
  act(() => {
    memory.guard.prompt!.props.onConfirm()
    memory.guard.prompt!.props.onCancel()
  })
  expect(memory.editing?.draft).toBe('mint')
  act(() => shell.press())
  expect(memory.editing).toBeNull()
  expect(memory.quickAdd).toBe('basil')
  act(() => {
    memory.guard.back()
  })
  act(() => memory.guard.prompt!.props.onCancel())
  expect(history).toEqual([])
  // A successful Quick Add clears its submitted value.
  act(() => memory.setQuickAdd(''))
  act(() => shell.press())
  expect(history).toEqual(['item'])
})
