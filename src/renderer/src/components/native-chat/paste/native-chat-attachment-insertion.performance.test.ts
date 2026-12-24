// @vitest-environment happy-dom
import { Editor } from '@tiptap/core'
import StarterKit from '@tiptap/starter-kit'
import { renderHook, act } from '@testing-library/react'
import { it, expect, vi } from 'vitest'
import { nativeChatPromptPills } from '../composer/editor/native-chat-prompt-document'
import { createPromptTextPositionTracking } from '../composer/editor/native-chat-prompt-text-position'
import { useNativeChatComposerPaste } from './use-native-chat-composer-paste'
import { createNativeChatPromptInput } from '../composer/editor/native-chat-prompt-input-adapter'
import { useNativeChatExternalAttachments } from '../attachments/intake/use-native-chat-external-attachments'
import { useNativeChatComposerAttachments } from '../attachments/chips/use-native-chat-composer-attachments'

vi.mock('@/store/index', async () => {
  const { create } = await import('zustand')
  return { useAppStore: create(() => ({ tabsByWorktree: {}, unifiedTabsByWorktree: {} })) }
})

it('maps once per pending point per step and does no work after a text-only menu paste', async ({
  onTestFinished
}) => {
  const textPositions = createPromptTextPositionTracking()
  const editor = new Editor({ extensions: [StarterKit] })
  const input = createNativeChatPromptInput({
    editor,
    textPositions,
    applyPosition: () => {},
    scopeKey: undefined,
    adopted: { current: undefined },
    hasUserCaret: () => false
  })
  const counts = () => {
    const tr = editor.state.tr.insertText('a').insertText('b')
    const spies = tr.mapping.maps.map((map) => vi.spyOn(map, 'mapResult'))
    const meta = vi.spyOn(tr, 'getMeta')
    textPositions.apply([tr])
    return [meta.mock.calls.length, ...spies.map((spy) => spy.mock.calls.length)]
  }
  const noop = () => {}
  const scope = 'pending-worktree-creation:attachment-test'
  const read = Promise.withResolvers<{ text: string; filePaths: string[]; hasImage: boolean }>()
  vi.stubGlobal('api', { ui: { readClipboardPasteContent: () => read.promise } })
  const { result, unmount } = renderHook(() => {
    const args = {
      attachmentScopeKey: scope,
      disabled: false,
      caret: 0,
      setNotice: noop,
      setCaret: noop
    }
    const chips = useNativeChatComposerAttachments({
      ...args,
      allowWithoutTarget: true,
      isComposing: () => false,
      resolveTarget: () => null,
      textareaRef: { current: input },
      setDraft: noop
    })
    const intake = useNativeChatExternalAttachments({
      ...args,
      ...chips,
      terminalTabId: 'test',
      draftScopeKey: scope,
      structuredSession: {
        sessionId: scope,
        attachmentStagingScope: scope,
        runtimeEnvironmentId: null
      }
    })
    return useNativeChatComposerPaste({
      ...args,
      ...chips,
      resolveAttachmentOwner: intake.resolveAttachmentOwner,
      captureExternalPaths: intake.captureExternalDrop,
      attachCopiedFiles: intake.attachExternalPaths,
      captureCopiedFiles: () => intake.captureReservedAttachments(),
      insertTypedText: (text) => editor.commands.insertContent(text)
    })
  })
  onTestFinished(() => {
    unmount()
    editor.destroy()
    vi.unstubAllGlobals()
  })
  expect(counts()).toEqual([0, 0, 0])
  result.current.pasteFromClipboard()
  expect(counts()).toEqual([1, 1, 1])
  await act(async () => {
    read.resolve({ text: 'words', filePaths: [], hasImage: false })
  })
  expect(editor.getText()).toBe('words')
  expect(counts()).toEqual([0, 0, 0])
  const points = Array.from({ length: 10 }, () => input.captureInsertion!()!)
  expect(counts()).toEqual([1, 10, 10])
  points.forEach((p) => p.dispose())
  expect(counts()).toEqual([0, 0, 0])
})

it.each([
  ['one drop', true],
  ['pasted files', false]
])('inserts %s in one step however many files it has', (_gesture, reserved) => {
  const textPositions = createPromptTextPositionTracking()
  const steps: number[] = []
  const editor = new Editor({
    extensions: [StarterKit, ...nativeChatPromptPills],
    onTransaction: ({ transaction }) => steps.push(transaction.steps.length)
  })
  const input = createNativeChatPromptInput({
    editor,
    textPositions,
    applyPosition: () => {},
    scopeKey: undefined,
    adopted: { current: undefined }
  })
  for (const count of [10, 100]) {
    const gesture = input.captureInsertion!()!
    const placements = Array.from({ length: count }, () =>
      reserved ? gesture.reserve() : input.captureInsertion!()!
    )
    steps.length = 0
    placements[0]!.insert(
      placements.map((_, i) => `/file-${i}.mov`),
      placements
    )
    expect(steps).toEqual([1])
    placements.forEach((p) => p.dispose())
    gesture.dispose()
  }
  editor.destroy()
})
