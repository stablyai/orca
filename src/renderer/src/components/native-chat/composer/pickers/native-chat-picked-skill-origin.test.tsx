// @vitest-environment happy-dom
import { act, cleanup, render, within } from '@testing-library/react'
import { Editor } from '@tiptap/react'
import { Slice } from '@tiptap/pm/model'
import { useRef, useState } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { nativeChatPromptPillKey } from '../../../../../../shared/native-chat/input/composer/dom/prompt-pill-keys'
import type { NativeChatSideChat } from '../../messages/actions/use-native-chat-side-chat'
import { NativeChatPromptEditor } from '../editor/NativeChatPromptEditor'
import type { NativeChatComposerInput } from '../editor/native-chat-composer-input'
import { useNativeChatPickerState } from './use-native-chat-picker-state'
import { useNativeChatResumeCommand } from './use-native-chat-resume-command'
import { useNativeChatSideChatCommand } from './use-native-chat-side-chat-command'
import { useNativeChatDraft } from '../../drafts/use-native-chat-draft'
import { structuredAgentSessionDraftScopeKey } from '../../drafts/native-chat-draft-scope'
import { parseStoredNativeChatComposerDraft } from '../../drafts/native-chat-composer-draft-storage'
import {
  openNativeChatEditDraft,
  readNativeChatComposerDraft,
  updateNativeChatComposerDraft
} from '../../drafts/native-chat-composer-draft-store'

beforeEach(() => vi.stubGlobal('api', { ui: { setMarkdownEditorFocused: vi.fn() } }))

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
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
  const malformedLeafStored = parseStoredNativeChatComposerDraft({
    text: ' /btw',
    document: {
      type: 'doc',
      content: [
        { type: 'paragraph', content: [{ type: 'text', text: { length: { toString: null } } }] }
      ]
    },
    skillOrigin: '/btw',
    images: [],
    savedAt: 1
  })
  expect(malformedLeafStored?.skillOrigin).toBeUndefined()

  // Monotonic single-pass cursor keeps a live /btw pill on a later non-quote line past an earlier plain /btw line.
  const multiLinePill = parseStoredNativeChatComposerDraft({
    text: '> q\n /btw plain\n/btw real',
    document: {
      type: 'doc',
      content: [
        { type: 'paragraph', content: [{ type: 'text', text: '> q' }] },
        { type: 'paragraph', content: [{ type: 'text', text: ' /btw plain' }] },
        {
          type: 'paragraph',
          content: [
            { type: 'nativeChatSkill', attrs: { token: '/btw', path: '/skills/btw/SKILL.md' } },
            { type: 'text', text: ' real' }
          ]
        }
      ]
    },
    skillOrigin: '/btw',
    images: [],
    savedAt: 1
  })
  expect(multiLinePill?.skillOrigin).toBe('/btw')
})
