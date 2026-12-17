// @vitest-environment happy-dom
import { act, cleanup, render, renderHook, within } from '@testing-library/react'
import { Editor } from '@tiptap/react'
import { Slice } from '@tiptap/pm/model'
import { useRef, useState, type ReactNode } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { useNativeChatSideChat } from './use-native-chat-side-chat'
import type { NativeChatForkSurface } from './use-native-chat-fork'
import type { NativeChatForkOutcome } from './native-chat-fork-launch'
import { useNativeChatSideChatCommand } from '../../composer/pickers/use-native-chat-side-chat-command'
import { useNativeChatResumeCommand } from '../../composer/pickers/use-native-chat-resume-command'
import { NativeChatPromptEditor } from '../../composer/editor/NativeChatPromptEditor'
import type { NativeChatComposerInput } from '../../composer/editor/native-chat-composer-input'
import { nativeChatPromptPillKey } from '../../../../../../shared/native-chat/input/composer/dom/prompt-pill-keys'
import { nativeChatComposerSendState } from '../../composer/submit/native-chat-composer-send-state'
import {
  openNativeChatEditDraft,
  readNativeChatComposerDraft,
  setNativeChatComposerDraftSkillOrigin,
  updateNativeChatComposerDraft
} from '../../drafts/native-chat-composer-draft-store'
import { parseStoredNativeChatComposerDraft } from '../../drafts/native-chat-composer-draft-storage'
import { promptHasSkillAtOffset } from '../../composer/editor/native-chat-prompt-document-text'
import { resolveNativeChatSkillOrigin } from '../../composer/pickers/native-chat-picked-skill-origin'
import { useNativeChatPickerState } from '../../composer/pickers/use-native-chat-picker-state'
import { useNativeChatDraft } from '../../drafts/use-native-chat-draft'
import { projectNativeChatPastedText } from '../../paste/native-chat-composer-pasted-text-references'
import { structuredAgentSessionDraftScopeKey } from '../../drafts/native-chat-draft-scope'
import {
  NativeChatViewTabContext,
  releaseNativeChatViewTabs
} from '../../pane/ownership/native-chat-view-memory'
import { useAppStore } from '@/store'
import type { Tab } from '../../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { NativeChatSideChat } from './use-native-chat-side-chat'

afterEach(cleanup)

function forkSurface(overrides: Partial<NativeChatForkSurface> = {}): NativeChatForkSurface {
  const surface = {
    support: { kind: 'known', fork: 'checkpoint', inheritedOriginal: false },
    pendingItemId: null,
    request: vi.fn(async () => ({ question: 'sent' as const })),
    contextFloorSequence: 0,
    forkableItemIds: new Set(['reply-1'])
  } satisfies Omit<NativeChatForkSurface, 'rowAction'>
  const merged = { ...surface, ...overrides }
  return { ...merged, rowAction: merged }
}

function renderSideChat(fork: NativeChatForkSurface) {
  const hook = renderHook(({ surface }) => useNativeChatSideChat(surface), {
    initialProps: { surface: fork }
  })
  // The transcript reports the finished reply a side chat forks through.
  act(() => hook.result.current!.reportForkPoint({ kind: 'ready', throughItemId: 'reply-1' }))
  return hook
}

it('says a fork is opening when the question is sent again while its side chat opens', async () => {
  const opening = forkSurface({ pendingItemId: 'reply-1' })
  const { result } = renderSideChat(opening)

  expect(result.current!.notReadyReason).toBe('Forking this chat…')
  await expect(result.current!.open('how to trigger the collapsing?')).resolves.toEqual({
    refused: 'Forking this chat…'
  })
  expect(opening.request).not.toHaveBeenCalled()
})

it('says side chats are not ready only while fork support is still unknown', async () => {
  const unknown = forkSurface({ support: { kind: 'unknown' } })
  const { result } = renderSideChat(unknown)

  await expect(result.current!.open('question')).resolves.toEqual({
    refused: 'Side chats are not ready yet. Try again in a moment.'
  })
})

it('opens a side chat through the newest finished reply', async () => {
  const ready = forkSurface()
  const { result } = renderSideChat(ready)

  expect(result.current!.notReadyReason).toBeNull()
  await expect(result.current!.open('question')).resolves.toEqual({ started: true })
  expect(ready.request).toHaveBeenCalledWith('reply-1', { question: 'question' })
})

function writeDraft(text: string): void {
  updateNativeChatComposerDraft(structuredAgentSessionDraftScopeKey('s'), { text }, 'immediate')
}

/** A chat whose fork stays pending from its request until the test settles it, as the pane's does. */
function useOpeningChat(settled: Promise<NativeChatForkOutcome>) {
  const [pendingItemId, setPendingItemId] = useState<string | null>(null)
  const fork = forkSurface({
    pendingItemId,
    request: async (throughItemId) => {
      setPendingItemId(throughItemId)
      try {
        return await settled
      } finally {
        setPendingItemId(null)
      }
    }
  })
  const sideChat = useNativeChatSideChat(fork)
  const command = useNativeChatSideChatCommand({
    structuredTransport: sideChat
      ? { sessionId: 's', onError: () => {}, capturePresentation: () => () => true, sideChat }
      : undefined,
    picker: {
      isPickedSkill: () => false,
      completeItem: () => {},
      autocomplete: { mode: 'none' }
    },
    editor: { setCaret: () => {} }
  })
  return { sideChat, command }
}

function sendButtonFor(draft: string, sideChatOpening: boolean, sideChatSent = sideChatOpening) {
  return nativeChatComposerSendState({
    agent: 'claude',
    draft,
    messageDelivery: true,
    imageAttachments: [],
    pastedTextSaving: false,
    disabled: false,
    structuredTransport: undefined,
    editSession: undefined,
    isWorking: true,
    canStop: true,
    orcaCommand: true,
    sideChatOpening,
    sideChatSent
  })
}

it('shows the side chat opening on Send from its first press until its fork settles', async () => {
  const fork = Promise.withResolvers<NativeChatForkOutcome>()
  const { result } = renderHook(() => useOpeningChat(fork.promise))
  act(() => result.current.sideChat!.reportForkPoint({ kind: 'ready', throughItemId: 'reply-1' }))
  const draft = '/btw how to trigger the collapsing?'
  expect(result.current.command.opening(draft)).toBe(false)
  expect(sendButtonFor(draft, false)).toMatchObject({
    sendPending: false,
    sendButtonDisabled: false
  })

  let opened: Promise<unknown> = Promise.resolve()
  act(() => {
    opened = result.current.sideChat!.open('how to trigger the collapsing?')
  })

  // The first Send is taken: Send shows the fork opening and waits, while the question stays put.
  expect(result.current.command.opening(draft)).toBe(true)
  expect(sendButtonFor(draft, true)).toMatchObject({
    sendPending: true,
    sendButtonDisabled: true,
    sendBlockedReason: 'Forking this chat…'
  })
  // A message to the chat itself is not held by the side chat.
  expect(result.current.command.opening('keep going')).toBe(false)

  await act(async () => {
    fork.resolve({ question: 'sent' })
    await opened
  })
  expect(result.current.command.opening(draft)).toBe(false)
  await expect(opened).resolves.toEqual({ started: true })
})

it('clears the opening state when the fork fails, so the question can be sent again', async () => {
  const fork = Promise.withResolvers<NativeChatForkOutcome>()
  const { result } = renderHook(() => useOpeningChat(fork.promise))
  act(() => result.current.sideChat!.reportForkPoint({ kind: 'ready', throughItemId: 'reply-1' }))
  let opened: Promise<unknown> = Promise.resolve()
  act(() => {
    opened = result.current.sideChat!.open('question')
  })
  expect(result.current.sideChat!.opening).toBe(true)

  await act(async () => {
    fork.resolve({ question: 'failed' })
    await opened
  })
  expect(result.current.sideChat!.opening).toBe(false)
  expect(result.current.sideChat!.notReadyReason).toBeNull()
  await expect(opened).resolves.toEqual({ started: false })
})

it('shows Send going out only for the side question that was sent', async () => {
  const fork = Promise.withResolvers<NativeChatForkOutcome>()
  const { result } = renderHook(() => useOpeningChat(fork.promise))
  act(() => result.current.sideChat!.reportForkPoint({ kind: 'ready', throughItemId: 'reply-1' }))
  const draft = '/btw how to trigger the collapsing?'
  writeDraft(draft)

  act(() => {
    expect(result.current.command.consume(draft)).toBe(true)
  })
  expect(result.current.command.sent(draft)).toBe(true)
  // Sent again while it opens: refused, and the first Send still shows it going out.
  act(() => {
    result.current.command.consume(draft)
  })
  await act(async () => {})
  expect(result.current.command.sent(draft)).toBe(true)
  // Another side question typed meanwhile waits, without claiming to be going out.
  const typed = '/btw something else'
  expect(result.current.command.opening(typed)).toBe(true)
  expect(result.current.command.sent(typed)).toBe(false)
  expect(sendButtonFor(typed, true, false)).toMatchObject({
    sendPending: false,
    sendButtonDisabled: true,
    sendBlockedReason: 'Forking this chat…'
  })

  await act(async () => {
    fork.resolve({ question: 'sent' })
    await fork.promise
  })
  expect(result.current.command.sent(draft)).toBe(false)
  expect(result.current.command.opening(typed)).toBe(false)
})

it('keeps the sent side question going out when the chat view is released and returns', async () => {
  const tab = { tabId: 'tab-1', worktreeId: 'wt-1' }
  useAppStore.setState({
    unifiedTabsByWorktree: {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these checks read only a tab's id.
      [tab.worktreeId]: [{ id: tab.tabId } as Tab]
    }
  })
  const inTab = ({ children }: { children: ReactNode }) => (
    <NativeChatViewTabContext value={tab}>{children}</NativeChatViewTabContext>
  )
  const fork = Promise.withResolvers<{ started: boolean }>()
  // The fork's own pending guard outlives the view; this chat stays opening throughout.
  const sideChat: NativeChatSideChat = {
    notReadyReason: null,
    opening: true,
    finishedForkItemId: 'reply-1',
    reportForkPoint: () => {},
    open: () => fork.promise
  }
  const useCommand = () =>
    useNativeChatSideChatCommand({
      structuredTransport: {
        sessionId: 's',
        onError: () => {},
        capturePresentation: () => () => true,
        sideChat
      },
      picker: {
        isPickedSkill: () => false,
        completeItem: () => {},
        autocomplete: { mode: 'none' }
      },
      editor: { setCaret: () => {} }
    })
  const draft = '/btw question'
  writeDraft(draft)
  try {
    const first = renderHook(useCommand, { wrapper: inTab })
    act(() => {
      first.result.current.consume(draft)
    })
    expect(first.result.current.sent(draft)).toBe(true)
    first.unmount()

    const returned = renderHook(useCommand, { wrapper: inTab })
    expect(returned.result.current.sent(draft)).toBe(true)

    await act(async () => {
      fork.resolve({ started: true })
      await fork.promise
    })
    expect(returned.result.current.sent(draft)).toBe(false)
  } finally {
    releaseNativeChatViewTabs([tab.tabId])
  }
})

it('persists quote-prefixed skill origin across separator edits and restart, and checks document skill pills at command offset', () => {
  const scope = structuredAgentSessionDraftScopeKey('skill-origin-restore')
  const quoted = '> excerpt\n\n/btw question'
  updateNativeChatComposerDraft(scope, { text: quoted }, 'immediate')
  setNativeChatComposerDraftSkillOrigin(scope, '/btw')
  expect(readNativeChatComposerDraft(scope).skillOrigin).toBe('/btw')

  // Deleting and restoring the blank separator line keeps the picked skill origin intact.
  updateNativeChatComposerDraft(scope, { text: '> excerpt\n/btw question' }, 'immediate')
  expect(readNativeChatComposerDraft(scope).skillOrigin).toBe('/btw')
  updateNativeChatComposerDraft(scope, { text: quoted }, 'immediate')
  expect(readNativeChatComposerDraft(scope).skillOrigin).toBe('/btw')

  // Restoring the stored record after a restart retains skillOrigin.
  const restored = parseStoredNativeChatComposerDraft({
    ...readNativeChatComposerDraft(scope),
    savedAt: 1
  })
  expect(restored?.skillOrigin).toBe('/btw')

  // Editing the /btw token itself drops skillOrigin.
  updateNativeChatComposerDraft(scope, { text: '> excerpt\n\n/bt question' }, 'immediate')
  expect(readNativeChatComposerDraft(scope).skillOrigin).toBeUndefined()

  // Document pills distinguish a picked command-position skill from a mid-question skill.
  const pickedAtCommand = {
    type: 'doc',
    content: [
      { type: 'paragraph', content: [{ type: 'text', text: '> excerpt' }] },
      { type: 'paragraph' },
      {
        type: 'paragraph',
        content: [
          { type: 'nativeChatSkill', attrs: { token: '/btw', path: '/skills/btw/SKILL.md' } },
          { type: 'text', text: ' question' }
        ]
      }
    ]
  }
  const pickedMidQuestion = {
    type: 'doc',
    content: [
      { type: 'paragraph', content: [{ type: 'text', text: '> excerpt' }] },
      { type: 'paragraph' },
      {
        type: 'paragraph',
        content: [
          { type: 'text', text: '/btw Explain ' },
          { type: 'nativeChatSkill', attrs: { token: '/btw', path: '/skills/btw/SKILL.md' } }
        ]
      }
    ]
  }
  expect(promptHasSkillAtOffset(pickedAtCommand, 11, '/btw')).toBe(true)
  expect(promptHasSkillAtOffset(pickedMidQuestion, 11, '/btw')).toBe(false)

  // Hook-level restart check: fresh picker state (null ref) keeps a restored picked /btw skill out of side chat.
  const openSideChat = vi.fn(async () => ({ started: true }))
  const sideChat: NativeChatSideChat = {
    notReadyReason: null,
    opening: false,
    finishedForkItemId: 'reply-1',
    reportForkPoint: () => {},
    open: openSideChat
  }
  const renderRestored = (draftScopeKey: string, draft: string, persistSkillOrigin = true) =>
    renderHook(() => {
      const picker = useNativeChatPickerState({
        agent: 'claude',
        terminalTabId: 'tab-restart',
        draftScopeKey,
        draft,
        caret: draft.length,
        agentCommands: [{ name: 'btw' }],
        recalledFromHistory: false,
        disabled: false,
        isComposing: () => false,
        persistSkillOrigin,
        textareaRef: { current: null },
        setDraft: () => {},
        setCaret: () => {},
        setActiveSuggestion: () => {}
      })
      const command = useNativeChatSideChatCommand({
        structuredTransport: {
          sessionId: 'skill-origin-restore',
          onError: () => {},
          capturePresentation: () => () => true,
          sideChat
        },
        picker,
        editor: { setCaret: () => {} }
      })
      return { picker, command }
    })

  // 1. Restored draft with persisted skillOrigin (no document pill) stays chat, not side chat.
  updateNativeChatComposerDraft(scope, { text: quoted, document: undefined }, 'immediate')
  setNativeChatComposerDraftSkillOrigin(scope, '/btw')
  const withOrigin = renderRestored(scope, quoted)
  expect(withOrigin.result.current.command.matchesDraft(quoted)).toBe(false)
  expect(withOrigin.result.current.command.consume(quoted)).toBe(false)
  expect(openSideChat).not.toHaveBeenCalled()
  withOrigin.unmount()

  // 2. Pre-change restored draft with only a document skill pill (no skillOrigin) agrees across picker & classification.
  updateNativeChatComposerDraft(
    scope,
    { text: quoted, document: pickedAtCommand, skillOrigin: undefined },
    'immediate'
  )
  expect(resolveNativeChatSkillOrigin(scope, quoted, null)).toBe('/btw')
  const withPillOnly = renderRestored(scope, quoted)
  expect(withPillOnly.result.current.command.matchesDraft(quoted)).toBe(false)
  expect(withPillOnly.result.current.command.consume(quoted)).toBe(false)
  expect(openSideChat).not.toHaveBeenCalled()
  withPillOnly.unmount()

  // 2b. Paste-projected draft text still resolves persisted skill origin for classification.
  const pasteId = '11111111-1111-4111-8111-111111111111'
  const withPaste = `/btw [Pasted text](orca-paste:${pasteId})`
  const pastedTextFiles = { [pasteId]: '/tmp/paste.txt' }
  updateNativeChatComposerDraft(
    scope,
    { text: withPaste, pastedTextFiles, document: undefined, skillOrigin: '/btw' },
    'immediate'
  )
  const projected = projectNativeChatPastedText(withPaste, pastedTextFiles)
  expect(projected).not.toBe(withPaste)
  expect(resolveNativeChatSkillOrigin(scope, projected, null)).toBe('/btw')
  const withPasteHook = renderRestored(scope, withPaste)
  expect(withPasteHook.result.current.picker.classifySend(projected)).toBe('chat')
  withPasteHook.unmount()

  // 2c. Real completeItem + useNativeChatDraft persists skillOrigin synchronously, and non-matching ref still falls back to pill for both isPickedSkill and classifySend.
  const liveScope = structuredAgentSessionDraftScopeKey('live-pick-origin')
  updateNativeChatComposerDraft(liveScope, { text: '> excerpt\n\n/bt' }, 'immediate')
  const live = renderHook(() => {
    const { draft, setDraft } = useNativeChatDraft(liveScope, () => false)
    const picker = useNativeChatPickerState({
      agent: 'claude',
      terminalTabId: 'tab-live',
      draftScopeKey: liveScope,
      draft,
      caret: draft.length,
      agentCommands: [{ name: 'btw' }, { name: 'review' }],
      recalledFromHistory: false,
      disabled: false,
      isComposing: () => false,
      textareaRef: { current: null },
      setDraft,
      setCaret: () => {},
      setActiveSuggestion: () => {}
    })
    return { draft, picker }
  })
  act(() =>
    live.result.current.picker.completeItem({
      kind: 'skill',
      id: 'skill:btw',
      name: 'btw',
      token: '/btw',
      description: null,
      path: '/skills/btw/SKILL.md',
      sources: []
    })
  )
  expect(readNativeChatComposerDraft(liveScope).text).toBe('> excerpt\n\n/btw ')
  expect(readNativeChatComposerDraft(liveScope).skillOrigin).toBe('/btw')
  // Simulate undo to a different leading skill pill while skillOriginRef still holds '/btw'.
  const reviewDraft = '/review '
  updateNativeChatComposerDraft(
    liveScope,
    {
      text: reviewDraft,
      document: {
        type: 'doc',
        content: [
          {
            type: 'paragraph',
            content: [
              {
                type: 'nativeChatSkill',
                attrs: { token: '/review', path: '/skills/review/SKILL.md' }
              },
              { type: 'text', text: ' ' }
            ]
          }
        ]
      }
    },
    'immediate'
  )
  expect(live.result.current.picker.isPickedSkill(reviewDraft)).toBe(true)
  expect(live.result.current.picker.classifySend(reviewDraft)).toBe('chat')
  live.unmount()

  // 3. Edit sessions (persistSkillOrigin: false) cannot clear the main draft's persisted skillOrigin.
  updateNativeChatComposerDraft(scope, { text: quoted, skillOrigin: '/btw' }, 'immediate')
  const editMode = renderRestored(scope, quoted, false)
  act(() => editMode.result.current.picker.clearSkillOrigin())
  expect(readNativeChatComposerDraft(scope).skillOrigin).toBe('/btw')
  editMode.unmount()

  // 4. Genuinely typed quote + /btw (neither skillOrigin nor command-position pill) opens side chat.
  updateNativeChatComposerDraft(
    scope,
    { text: quoted, document: undefined, skillOrigin: undefined },
    'immediate'
  )
  const typed = renderRestored(scope, quoted)
  expect(typed.result.current.command.matchesDraft(quoted)).toBe(true)
  act(() => {
    expect(typed.result.current.command.consume(quoted)).toBe(true)
  })
  expect(openSideChat).toHaveBeenCalledWith('> excerpt\n\nquestion')
  typed.unmount()
})

function skillItem(name: string) {
  return {
    kind: 'skill' as const,
    id: `skill:${name}`,
    name,
    token: `/${name}`,
    description: null,
    path: `/skills/${name}/SKILL.md`,
    sources: []
  }
}

function pastePlainText(editor: Editor, text: string): void {
  const clipboardData = new DataTransfer()
  clipboardData.setData('text/plain', text)
  const event = new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true })
  expect(
    editor.view.someProp('handlePaste', (handler) => handler(editor.view, event, Slice.empty))
  ).toBe(true)
}

type SkillOriginHarnessApi = {
  draft: string
  picker: ReturnType<typeof useNativeChatPickerState>
  resume: ReturnType<typeof useNativeChatResumeCommand>
  side: ReturnType<typeof useNativeChatSideChatCommand>
}

function mountSkillOriginComposer(args: {
  sessionId: string
  scopeKey?: string
  persistSkillOrigin?: boolean
  openSideChat: NativeChatSideChat['open']
  runFork: () => string | null
}) {
  const latest: { current: SkillOriginHarnessApi | null } = { current: null }
  const sideChat: NativeChatSideChat = {
    notReadyReason: null,
    opening: false,
    finishedForkItemId: 'reply-1',
    reportForkPoint: () => {},
    open: args.openSideChat
  }
  const resolvedScope = args.scopeKey ?? structuredAgentSessionDraftScopeKey(args.sessionId)
  function ComposerHarness() {
    const { draft, setDraft } = useNativeChatDraft(resolvedScope, () => false)
    const [caret, setCaret] = useState(draft.length)
    const [, setActiveSuggestion] = useState(0)
    const inputRef = useRef<NativeChatComposerInput | null>(null)
    const picker = useNativeChatPickerState({
      agent: 'claude',
      terminalTabId: `tab-${args.sessionId}`,
      draftScopeKey: resolvedScope,
      draft,
      caret,
      agentCommands: [{ name: 'fork' }, { name: 'btw' }],
      recalledFromHistory: false,
      disabled: false,
      isComposing: () => false,
      persistSkillOrigin: args.persistSkillOrigin,
      textareaRef: inputRef,
      setDraft,
      setCaret,
      setActiveSuggestion
    })
    const resume = useNativeChatResumeCommand({
      structuredTransport: {
        worktreeId: 'wt-1',
        fork: { run: args.runFork }
      },
      agent: 'claude',
      terminalTabId: `tab-${args.sessionId}`,
      picker,
      editor: { textareaRef: inputRef, setDraft, setCaret, setActiveSuggestion },
      setNotice: () => {}
    })
    const side = useNativeChatSideChatCommand({
      structuredTransport: {
        sessionId: args.sessionId,
        onError: () => {},
        capturePresentation: () => () => true,
        sideChat
      },
      picker,
      editor: { setCaret }
    })
    latest.current = { draft, picker, resume, side }
    return (
      <NativeChatPromptEditor
        scopeKey={resolvedScope}
        inputRef={inputRef}
        initialValue={draft}
        disabled={false}
        placeholder="Message"
        sideChat
        onChange={(element) => {
          const nextCaret = element.selectionStart ?? element.value.length
          setDraft(element.value)
          setCaret(nextCaret)
          picker.handleDraftOrCaretChange(element.value, nextCaret)
        }}
        onSelect={(element) => {
          const nextCaret = element.selectionStart ?? element.value.length
          setCaret(nextCaret)
          picker.handleDraftOrCaretChange(element.value, nextCaret)
        }}
      />
    )
  }

  const view = render(<ComposerHarness />)
  const textbox = within(view.container).getByRole('textbox')
  if (!('editor' in textbox) || !(textbox.editor instanceof Editor)) {
    throw new Error('prompt editor not mounted')
  }
  return { view, editor: textbox.editor, latest, scopeKey: resolvedScope }
}

it('clears stale picked-skill origin when a skill pill is deleted in leading, quoted, and edit-session drafts, and restores it on undo', () => {
  const openSideChat = vi.fn(async () => ({ started: true }))
  const runFork = vi.fn(() => null)

  // Trigger (a) leading /fork: pick skill, type plain /fork after it, Delete pill -> runs /fork; Undo restores pill.
  const forkSession = 'stale-origin-fork-delete'
  const forkScope = structuredAgentSessionDraftScopeKey(forkSession)
  updateNativeChatComposerDraft(forkScope, { text: '/fo' }, 'immediate')
  const forkMount = mountSkillOriginComposer({ sessionId: forkSession, openSideChat, runFork })
  act(() => {
    forkMount.latest.current!.picker.completeItem(skillItem('fork'))
  })
  expect(forkMount.latest.current!.draft).toBe('/fork ')
  expect(forkMount.latest.current!.resume.matchesDraft('/fork ')).toBe(false)

  act(() => {
    forkMount.editor.commands.insertContent('/fork')
  })
  expect(forkMount.latest.current!.draft).toBe('/fork /fork')
  act(() => {
    forkMount.editor.commands.setTextSelection(1)
    expect(nativeChatPromptPillKey(forkMount.editor.view, 'Delete')).toBe(true)
  })
  expect(forkMount.latest.current!.draft).toBe(' /fork')
  expect(readNativeChatComposerDraft(forkScope).skillOrigin).toBeUndefined()
  expect(forkMount.latest.current!.picker.isPickedSkill(' /fork')).toBe(false)
  expect(forkMount.latest.current!.resume.matchesDraft(' /fork')).toBe(true)
  // Undo restores the live skill pill, which resumes overriding Orca's /fork command.
  act(() => {
    expect(forkMount.editor.commands.undo()).toBe(true)
  })
  expect(forkMount.latest.current!.draft).toBe('/fork /fork')
  expect(forkMount.latest.current!.picker.isPickedSkill('/fork /fork')).toBe(true)
  expect(forkMount.latest.current!.resume.matchesDraft('/fork /fork')).toBe(false)
  // Re-delete pill and verify Send runs Orca's /fork command.
  act(() => {
    forkMount.editor.commands.setTextSelection(1)
    expect(nativeChatPromptPillKey(forkMount.editor.view, 'Delete')).toBe(true)
  })
  act(() => {
    expect(forkMount.latest.current!.resume.consume(' /fork')).toBe(true)
  })
  expect(runFork).toHaveBeenCalledTimes(1)
  forkMount.view.unmount()

  // Trigger (a) quote-prefixed /btw: pick skill below quote, type plain /btw, Delete pill -> opens side chat.
  const quotedSession = 'stale-origin-quoted-btw-delete'
  const quotedScope = structuredAgentSessionDraftScopeKey(quotedSession)
  updateNativeChatComposerDraft(quotedScope, { text: '> excerpt\n\n/bt' }, 'immediate')
  const quotedMount = mountSkillOriginComposer({ sessionId: quotedSession, openSideChat, runFork })
  act(() => {
    quotedMount.latest.current!.picker.completeItem(skillItem('btw'))
  })
  act(() => {
    quotedMount.editor.commands.insertContent('/btw')
  })
  expect(quotedMount.latest.current!.draft).toBe('> excerpt\n\n/btw /btw')
  const pillPos =
    quotedMount.editor.state.doc.child(0).nodeSize +
    quotedMount.editor.state.doc.child(1).nodeSize +
    1
  act(() => {
    quotedMount.editor.commands.setTextSelection(pillPos)
    expect(nativeChatPromptPillKey(quotedMount.editor.view, 'Delete')).toBe(true)
  })
  expect(quotedMount.latest.current!.draft).toBe('> excerpt\n\n /btw')
  expect(readNativeChatComposerDraft(quotedScope).skillOrigin).toBeUndefined()
  expect(quotedMount.latest.current!.side.matchesDraft('> excerpt\n\n /btw')).toBe(true)
  act(() => {
    expect(quotedMount.latest.current!.side.consume('> excerpt\n\n /btw')).toBe(true)
  })
  expect(openSideChat).toHaveBeenCalledWith('> excerpt')
  quotedMount.view.unmount()

  // Document-backed edit session (own ephemeral scope, persistSkillOrigin: false) clears stale ref on pill delete.
  const mainScope = structuredAgentSessionDraftScopeKey('edit-session-main')
  updateNativeChatComposerDraft(mainScope, { text: '/fork ', skillOrigin: '/fork' }, 'immediate')
  const editScope = 'edit:stale-origin-test'
  openNativeChatEditDraft(editScope, { text: '/fo', images: [] })
  const editMount = mountSkillOriginComposer({
    sessionId: 'edit-session-main',
    scopeKey: editScope,
    persistSkillOrigin: false,
    openSideChat,
    runFork
  })
  act(() => {
    editMount.latest.current!.picker.completeItem(skillItem('fork'))
  })
  expect(editMount.latest.current!.picker.isPickedSkill('/fork ')).toBe(true)
  act(() => {
    editMount.editor.commands.insertContent('/fork')
  })
  act(() => {
    editMount.editor.commands.setTextSelection(1)
    expect(nativeChatPromptPillKey(editMount.editor.view, 'Delete')).toBe(true)
  })
  expect(editMount.latest.current!.draft).toBe(' /fork')
  expect(editMount.latest.current!.picker.isPickedSkill(' /fork')).toBe(false)
  expect(readNativeChatComposerDraft(mainScope).skillOrigin).toBe('/fork')
  editMount.view.unmount()
})

it('clears stale picked-skill origin on select-all paste both live and after restart, while preserving separator edits and live restored pills', () => {
  const openSideChat = vi.fn(async () => ({ started: true }))
  const runFork = vi.fn(() => null)

  // Trigger (b) leading /btw without restart: pick skill, select-all + paste plain "/btw new question".
  const liveSession = 'stale-origin-leading-btw-live-paste'
  const liveScope = structuredAgentSessionDraftScopeKey(liveSession)
  updateNativeChatComposerDraft(liveScope, { text: '/bt' }, 'immediate')
  const liveMount = mountSkillOriginComposer({ sessionId: liveSession, openSideChat, runFork })
  act(() => {
    liveMount.latest.current!.picker.completeItem(skillItem('btw'))
  })
  expect(liveMount.latest.current!.draft).toBe('/btw ')
  expect(liveMount.latest.current!.side.matchesDraft('/btw ')).toBe(false)
  act(() => {
    liveMount.editor.commands.selectAll()
    pastePlainText(liveMount.editor, '/btw live paste')
  })
  expect(liveMount.latest.current!.draft).toBe('/btw live paste')
  expect(readNativeChatComposerDraft(liveScope).skillOrigin).toBeUndefined()
  expect(liveMount.latest.current!.picker.isPickedSkill('/btw live paste')).toBe(false)
  expect(liveMount.latest.current!.side.matchesDraft('/btw live paste')).toBe(true)
  act(() => {
    expect(liveMount.latest.current!.side.consume('/btw live paste')).toBe(true)
  })
  expect(openSideChat).toHaveBeenCalledWith('live paste')
  liveMount.view.unmount()

  // Trigger (b) leading /btw after simulated renderer restart: untouched stays picked skill, select-all paste opens side chat.
  const leadingRestartSession = 'stale-origin-leading-btw-restart'
  const leadingRestartScope = structuredAgentSessionDraftScopeKey(leadingRestartSession)
  updateNativeChatComposerDraft(leadingRestartScope, { text: '/bt' }, 'immediate')
  const firstLeading = mountSkillOriginComposer({
    sessionId: leadingRestartSession,
    openSideChat,
    runFork
  })
  act(() => {
    firstLeading.latest.current!.picker.completeItem(skillItem('btw'))
  })
  const restoredLeading = parseStoredNativeChatComposerDraft({
    ...readNativeChatComposerDraft(leadingRestartScope),
    savedAt: 1
  })
  expect(restoredLeading?.skillOrigin).toBe('/btw')
  firstLeading.view.unmount()
  updateNativeChatComposerDraft(leadingRestartScope, restoredLeading!, 'immediate')

  const reopenedLeading = mountSkillOriginComposer({
    sessionId: leadingRestartSession,
    openSideChat,
    runFork
  })
  expect(reopenedLeading.latest.current!.side.matchesDraft('/btw ')).toBe(false)
  act(() => {
    reopenedLeading.editor.commands.selectAll()
    pastePlainText(reopenedLeading.editor, '/btw new question')
  })
  expect(reopenedLeading.latest.current!.draft).toBe('/btw new question')
  expect(readNativeChatComposerDraft(leadingRestartScope).skillOrigin).toBeUndefined()
  expect(reopenedLeading.latest.current!.side.matchesDraft('/btw new question')).toBe(true)
  act(() => {
    expect(reopenedLeading.latest.current!.side.consume('/btw new question')).toBe(true)
  })
  expect(openSideChat).toHaveBeenCalledWith('new question')
  reopenedLeading.view.unmount()

  // Trigger (b) quote-prefixed /btw: survives separator edits + restart, then select-all paste opens side chat.
  const btwSession = 'stale-origin-btw-paste'
  const btwScope = structuredAgentSessionDraftScopeKey(btwSession)
  updateNativeChatComposerDraft(btwScope, { text: '> excerpt\n\n/bt' }, 'immediate')
  const firstBtw = mountSkillOriginComposer({ sessionId: btwSession, openSideChat, runFork })
  act(() => {
    firstBtw.latest.current!.picker.completeItem(skillItem('btw'))
  })
  expect(firstBtw.latest.current!.draft).toBe('> excerpt\n\n/btw ')
  expect(readNativeChatComposerDraft(btwScope).skillOrigin).toBe('/btw')

  act(() => {
    const pos = firstBtw.editor.state.doc.child(0).nodeSize + 1
    firstBtw.editor.view.dispatch(firstBtw.editor.state.tr.delete(pos - 1, pos + 1))
  })
  expect(firstBtw.latest.current!.draft).toBe('> excerpt\n/btw ')
  expect(readNativeChatComposerDraft(btwScope).skillOrigin).toBe('/btw')
  act(() => {
    const pos = firstBtw.editor.state.doc.child(0).nodeSize
    firstBtw.editor.view.dispatch(
      firstBtw.editor.state.tr.insert(pos, firstBtw.editor.schema.nodes.paragraph.create())
    )
  })
  expect(firstBtw.latest.current!.draft).toBe('> excerpt\n\n/btw ')
  expect(firstBtw.latest.current!.side.matchesDraft('> excerpt\n\n/btw ')).toBe(false)
  firstBtw.view.unmount()

  const restoredRecord = parseStoredNativeChatComposerDraft({
    ...readNativeChatComposerDraft(btwScope),
    savedAt: 1
  })
  expect(restoredRecord?.skillOrigin).toBe('/btw')
  updateNativeChatComposerDraft(btwScope, restoredRecord!, 'immediate')

  const reopenedBtw = mountSkillOriginComposer({ sessionId: btwSession, openSideChat, runFork })
  expect(reopenedBtw.latest.current!.side.matchesDraft('> excerpt\n\n/btw ')).toBe(false)
  act(() => {
    reopenedBtw.editor.commands.selectAll()
    pastePlainText(reopenedBtw.editor, '/btw after quote')
  })
  expect(reopenedBtw.latest.current!.draft).toBe('/btw after quote')
  expect(readNativeChatComposerDraft(btwScope).skillOrigin).toBeUndefined()
  expect(reopenedBtw.latest.current!.side.matchesDraft('/btw after quote')).toBe(true)
  act(() => {
    expect(reopenedBtw.latest.current!.side.consume('/btw after quote')).toBe(true)
  })
  expect(openSideChat).toHaveBeenCalledWith('after quote')
  reopenedBtw.view.unmount()

  // Stale or damaged persisted records drop skillOrigin safely without throwing.
  const staleStored = parseStoredNativeChatComposerDraft({
    text: '/btw new question',
    document: {
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: '/btw new question' }] }]
    },
    skillOrigin: '/btw',
    images: [],
    savedAt: 1
  })
  expect(staleStored?.skillOrigin).toBeUndefined()
  const damagedStored = parseStoredNativeChatComposerDraft({
    text: '/btw new question',
    document: { type: 'doc', content: [null] },
    skillOrigin: '/btw',
    images: [],
    savedAt: 1
  })
  expect(damagedStored?.skillOrigin).toBeUndefined()
})
