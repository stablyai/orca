// @vitest-environment happy-dom
// A worktree's chat composer is replaced when creation finishes; a dictation started in the old one must follow its draft.
import { act, cleanup, render, renderHook, screen } from '@testing-library/react'
import { createRef, type RefObject } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { moveNativeChatComposerDraft } from '../native-chat/drafts/native-chat-composer-draft-move'
import {
  readNativeChatComposerDraft,
  updateNativeChatComposerDraft
} from '../native-chat/drafts/native-chat-composer-draft-store'
import { clearNativeChatComposerDraftsForTests } from '../native-chat/drafts/native-chat-draft-reset'
import { useNativeChatComposerEditSession } from '../native-chat/queue/editing/use-native-chat-composer-edit-session'
import type { NativeChatComposerHandle } from '../native-chat/composer/native-chat-composer-types'
import { captureInsertionTarget } from './dictation-insertion-target'
import { dictationPillAnchorFor } from './dictation-pill-anchor'
import { DictationPillShell } from './DictationPillShell'
import {
  createDictationKeptRecording,
  type DictationKeptRecording
} from './dictation-kept-recording'
import type { DictationSession } from './dictation-session-machine'
import { createDictationTranscriptDelivery } from './dictation-transcript-delivery'
import { useDictationQueuedSend } from './use-dictation-queued-send'

vi.mock('../native-chat/composer/pickers/use-native-chat-picker-command-dispatch', () => ({
  useNativeChatPickerCommandDispatch: () => () => {}
}))

type EditSessionArgs = Parameters<typeof useNativeChatComposerEditSession>[0]
const noop = (): void => {}
// Declines typed text, so words go through the draft store.
const handle: NativeChatComposerHandle = {
  insertAgentReferences: () => false,
  focus: () => true,
  insertTypedText: () => false,
  acceptsText: () => true,
  appendText: noop,
  handlePasteEvent: noop,
  pasteFromClipboard: noop,
  contains: () => false
}
const PENDING = 'pending-worktree-creation:one'
const CHAT = 'agent-session:one'
const OTHER_CHAT = 'agent-session:other'
const writeClipboardText = vi.fn(async (_text: string) => {})

/** Mounts a composer's real draft wiring on a focused box. */
function openComposer(
  draftScopeKey: string,
  { top = 600, onSend = noop }: { top?: number; onSend?: () => void } = {}
): { send: () => void; close: () => void } {
  const box = document.createElement('div')
  box.tabIndex = 0
  box.getBoundingClientRect = () => new DOMRect(100, top, 600, 80)
  document.body.append(box)
  box.focus()
  const { result, unmount } = renderHook(() =>
    useNativeChatComposerEditSession({
      editSession: undefined,
      root: { current: box },
      handle: { current: handle },
      ref: createRef<NativeChatComposerHandle>(),
      draftScopeKey,
      agent: 'claude',
      structuredTransport: undefined,
      sendStructured: noop,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub; the picker dispatch that reads it is mocked above.
      ptyCommandRouting: {} as EditSessionArgs['ptyCommandRouting'],
      setNotice: noop,
      disabled: false,
      sendHeld: false,
      submission: { send: onSend, messageDelivery: true },
      peekSendClassification: () => 'chat',
      completeItem: noop
    })
  )
  return {
    send: () => result.current.send(),
    close: () => {
      unmount()
      box.remove()
    }
  }
}

/** The real removal a finished or cancelled creation runs. */
function removePendingCreation(): void {
  const { beginPendingWorktreeCreation, removePendingWorktreeCreation } = useAppStore.getState()
  beginPendingWorktreeCreation({
    creationId: 'one',
    phase: 'creating',
    status: 'creating',
    startedAt: 0,
    indeterminate: false,
    loaderVisible: true,
    request: {
      repoId: 'repo',
      name: 'one',
      setupDecision: 'skip',
      agent: 'claude',
      pendingFirstAgentMessageRename: false,
      note: '',
      startupPlan: null,
      quickPrompt: '',
      quickTelemetry: null
    }
  })
  removePendingWorktreeCreation('one', { cleanupVm: false })
}

function renderPill(): HTMLElement {
  const anchor = dictationPillAnchorFor(captureInsertionTarget())
  render(
    <DictationPillShell anchor={anchor} testId="pill">
      listening
    </DictationPillShell>
  )
  return screen.getByTestId('pill')
}

beforeEach(() => {
  vi.stubGlobal('api', { ui: { writeClipboardText } })
})
afterEach(() => {
  cleanup()
  clearNativeChatComposerDraftsForTests()
  writeClipboardText.mockClear()
  vi.unstubAllGlobals()
  document.body.replaceChildren()
})

it('lands words after the handover once, in the chat the draft moved to', async () => {
  const pending = openComposer(PENDING)
  updateNativeChatComposerDraft(PENDING, { text: 'Fix the search page.' }, 'immediate')
  const target = captureInsertionTarget()
  const deliver = createDictationTranscriptDelivery()
  deliver('Keep its filters', target)
  await deliver.settled()
  // Another creation finishing first must not take this dictation with it.
  await moveNativeChatComposerDraft('pending-worktree-creation:two', OTHER_CHAT)
  await moveNativeChatComposerDraft(PENDING, CHAT)
  pending.close()
  // The user has already moved on to another chat.
  openComposer(OTHER_CHAT)
  deliver('when you come back.', target)

  expect(await deliver.settled()).toBe(true)
  expect(readNativeChatComposerDraft(CHAT).text).toBe(
    'Fix the search page. Keep its filters when you come back.'
  )
  expect(readNativeChatComposerDraft(PENDING).text).toBe('')
  expect(readNativeChatComposerDraft(OTHER_CHAT).text).toBe('')
})

it('copies words to the clipboard once the creation is discarded', async () => {
  const pending = openComposer(PENDING)
  const target = captureInsertionTarget()
  const deliver = createDictationTranscriptDelivery()
  removePendingCreation()
  pending.close()
  deliver('Keep its filters', target)

  expect(await deliver.settled()).toBe(false)
  expect(writeClipboardText.mock.calls).toEqual([['Keep its filters']])
  expect(readNativeChatComposerDraft(PENDING).text).toBe('')
})

it('lands words held for cleanup once, in the chat the draft moved to', async () => {
  const pending = openComposer(PENDING)
  const target = captureInsertionTarget()
  const deliver = createDictationTranscriptDelivery(true)
  deliver('um keep its filters', target)
  await moveNativeChatComposerDraft(PENDING, CHAT)
  openComposer(CHAT)
  pending.close()
  removePendingCreation()
  deliver.releaseHeld('Keep its filters.', target)

  expect(await deliver.settled()).toBe(true)
  expect(readNativeChatComposerDraft(CHAT).text).toBe('Keep its filters.')
  expect(readNativeChatComposerDraft(PENDING).text).toBe('')
  expect(writeClipboardText.mock.calls).toEqual([])
})

it('holds a Send made after the handover for the last words, then sends once', async () => {
  const pending = openComposer(PENDING)
  const target = captureInsertionTarget()
  const deliver = createDictationTranscriptDelivery()
  const sessionRef: RefObject<DictationSession> = {
    current: { phase: 'listening', run: 1, sessionId: 'session', heardFinalText: true }
  }
  const keptRef: RefObject<DictationKeptRecording | null> = {
    current: createDictationKeptRecording(target, deliver, {})
  }
  const dictation = renderHook(() => useDictationQueuedSend(sessionRef, keptRef))
  deliver('Fix the search page.', target)
  await deliver.settled()
  await moveNativeChatComposerDraft(PENDING, CHAT)
  const sent: string[] = []
  const chat = openComposer(CHAT, {
    onSend: () => sent.push(readNativeChatComposerDraft(CHAT).text)
  })
  pending.close()
  act(() => chat.send())
  expect(sent).toEqual([])
  deliver('Keep its filters.', target)
  await act(() => dictation.result.current.release(1, true))

  expect(sent).toEqual(['Fix the search page. Keep its filters.'])
})

it('keeps the pill above the composer that replaces the one it started in', async () => {
  const pending = openComposer(PENDING)
  const pill = renderPill()
  await act(async () => {
    await moveNativeChatComposerDraft(PENDING, CHAT)
    openComposer(CHAT, { top: 500 })
    pending.close()
  })
  // 8px above a composer whose top is at 500.
  expect(pill.style.bottom).toBe(`${window.innerHeight - 492}px`)
})

it('brings the pill back when the draft moves after its composer is gone', async () => {
  const pending = openComposer(PENDING)
  const pill = renderPill()
  await act(async () => {
    openComposer(CHAT, { top: 500 })
    pending.close()
  })
  expect(pill.style.bottom).toBe('')
  await act(async () => moveNativeChatComposerDraft(PENDING, CHAT))
  expect(pill.style.bottom).toBe(`${window.innerHeight - 492}px`)
})
