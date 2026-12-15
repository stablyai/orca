// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import type { editor as monacoEditor } from 'monaco-editor'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  useDiffCommentDraftZone,
  type UseDiffCommentDraftZoneArgs
} from './diff-comment-draft-zone'
import { renderDiffCommentDraftCard } from './diff-comment-zone-card'

vi.mock('./diff-comment-zone-card', () => ({ renderDiffCommentDraftCard: vi.fn() }))

const frames = new Map<number, FrameRequestCallback>()

beforeEach(() => {
  let nextFrame = 0
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    frames.set(++nextFrame, callback)
    return nextFrame
  })
  vi.stubGlobal('cancelAnimationFrame', (frame: number) => frames.delete(frame))
})

afterEach(() => {
  frames.clear()
  vi.unstubAllGlobals()
  vi.mocked(renderDiffCommentDraftCard).mockClear()
})

function runFrames(): void {
  const pending = [...frames.values()]
  frames.clear()
  pending.forEach((callback) => callback(0))
}

function createFakeEditor(lines: string[]): monacoEditor.ICodeEditor {
  let nextZone = 0
  const accessor = {
    addZone: () => `zone-${++nextZone}`,
    removeZone: () => {},
    layoutZone: () => {}
  }
  const editor = {
    getModel: () => ({ getLinesContent: () => lines }),
    changeViewZones: (callback: (zones: typeof accessor) => void) => callback(accessor),
    focus: () => {}
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the draft zone hook calls only getModel, changeViewZones and focus on its editor.
  return editor as unknown as monacoEditor.ICodeEditor
}

function lastDraftCard(): {
  draft: Parameters<typeof renderDiffCommentDraftCard>[1]
  context: Parameters<typeof renderDiffCommentDraftCard>[2]
} {
  const call = vi.mocked(renderDiffCommentDraftCard).mock.calls.at(-1)
  if (!call) {
    throw new Error('no draft card rendered')
  }
  return { draft: call[1], context: call[2] }
}

it('keeps a newer carried draft when an older displaced submit fails', async () => {
  const settleSubmits: ((saved: boolean) => void)[] = []
  const onCreateComment = vi.fn(
    () => new Promise<boolean>((resolve) => settleSubmits.push(resolve))
  )
  const lines = ['one', 'two', 'three']
  const initialProps: UseDiffCommentDraftZoneArgs = {
    editor: createFakeEditor(lines),
    captureCreateComment: true,
    onCreateComment
  }
  const { result, rerender } = renderHook(useDiffCommentDraftZone, { initialProps })

  act(() => result.current.onAddCommentClickRef.current({ lineNumber: 1, top: 0 }))
  let olderSubmit: Promise<boolean> | undefined
  act(() => {
    olderSubmit = lastDraftCard().context.onSubmit('older note')
  })
  act(() => result.current.onAddCommentClickRef.current({ lineNumber: 3, top: 0 }))
  lastDraftCard().context.onBodyChange?.('newer note')

  // A file refresh drops the editor, carrying the newer draft until the replacement mounts.
  rerender({ ...initialProps, editor: null })
  await act(async () => {
    settleSubmits[0]?.(false)
    await olderSubmit
  })
  rerender({ ...initialProps, editor: createFakeEditor(lines) })
  act(runFrames)

  expect(lastDraftCard().draft).toEqual({ lineNumber: 3 })
  expect(lastDraftCard().context.initialBody).toBe('newer note')
})

it('keeps a draft visible at its carried position when its anchor line was edited', () => {
  const initialProps: UseDiffCommentDraftZoneArgs = {
    editor: createFakeEditor(['one', 'two', 'three', 'four']),
    captureCreateComment: true,
    onCreateComment: async () => true
  }
  const { result, rerender } = renderHook(useDiffCommentDraftZone, { initialProps })

  act(() => result.current.onAddCommentClickRef.current({ startLine: 2, lineNumber: 3, top: 0 }))
  lastDraftCard().context.onBodyChange?.('carried note')
  rerender({ ...initialProps, editor: createFakeEditor(['one', 'two', 'three edited', 'four']) })
  act(runFrames)

  expect(lastDraftCard().draft).toEqual({ startLine: 2, lineNumber: 3 })
  expect(lastDraftCard().context.initialBody).toBe('carried note')

  rerender({ ...initialProps, editor: createFakeEditor(['one', 'two edited']) })
  act(runFrames)

  expect(lastDraftCard().draft).toEqual({ startLine: 2, lineNumber: 2 })
  expect(lastDraftCard().context.initialBody).toBe('carried note')
})
