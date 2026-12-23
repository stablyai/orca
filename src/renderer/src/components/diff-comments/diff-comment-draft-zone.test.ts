// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import type { editor as monacoEditor } from 'monaco-editor'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { DiffComment } from '../../../../shared/file-review/diff-comment-types'
import { formatDiffComments } from '../../../../shared/file-review/diff-comments-format'
import { normalizeDiffComment } from '@/store/slices/diff-comments/diff-comment-persistence'
import {
  useDiffCommentDraftZone,
  type UseDiffCommentDraftZoneArgs
} from './diff-comment-draft-zone'
import { EDITOR_PARK_SCOPE_ATTR, hasActiveDiffCommentDraft } from './active-diff-comment-drafts'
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

function createFakeEditor(lines: string[], scope?: string): monacoEditor.ICodeEditor {
  const node = document.createElement('div')
  if (scope) {
    node.setAttribute(EDITOR_PARK_SCOPE_ATTR, scope)
  }
  let nextZone = 0
  const accessor = {
    addZone: () => `zone-${++nextZone}`,
    removeZone: () => {},
    layoutZone: () => {}
  }
  const editor = {
    getDomNode: () => node,
    getModel: () => ({ getLinesContent: () => lines }),
    changeViewZones: (callback: (zones: typeof accessor) => void) => callback(accessor),
    focus: () => {}
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fake implements the editor methods used by the draft zone.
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

it('recovers a queued failure after a collapsed submit succeeds and releases parking on cancel', async () => {
  const first = Promise.withResolvers<boolean>()
  const second = Promise.withResolvers<boolean>()
  const initialProps: UseDiffCommentDraftZoneArgs = {
    editor: createFakeEditor(['one', 'two'], 'collapsed'),
    onCreateComment: ({ lineNumber }) => (lineNumber === 1 ? first : second).promise
  }
  const { result, rerender } = renderHook(useDiffCommentDraftZone, { initialProps })
  result.current.onAddCommentClickRef.current({ lineNumber: 1, top: 0 })
  const older = lastDraftCard().context.onSubmit('retry me')
  result.current.onAddCommentClickRef.current({ lineNumber: 2, top: 0 })
  const newer = lastDraftCard().context.onSubmit('sent')
  first.resolve(false)
  await older
  rerender({ ...initialProps, editor: null })
  second.resolve(true)
  await newer
  expect(hasActiveDiffCommentDraft('collapsed')).toBe(true)

  rerender(initialProps)
  act(runFrames)
  expect(lastDraftCard().context.initialBody).toBe('retry me')
  lastDraftCard().context.onCancel()
  expect(hasActiveDiffCommentDraft('collapsed')).toBe(false)
})

it('does not protect a stashed draft again when a save settles after unmount', async () => {
  const save = Promise.withResolvers<boolean>()
  const initialProps: UseDiffCommentDraftZoneArgs = {
    editor: createFakeEditor(['one', 'two'], 'unmounted'),
    onCreateComment: () => save.promise
  }
  const { result, rerender, unmount } = renderHook(useDiffCommentDraftZone, { initialProps })
  result.current.onAddCommentClickRef.current({ lineNumber: 1, top: 0 })
  const older = lastDraftCard().context.onSubmit('saving')
  result.current.onAddCommentClickRef.current({ lineNumber: 2, top: 0 })
  lastDraftCard().context.onBodyChange?.('stashed')
  rerender({ ...initialProps, editor: null })
  expect(hasActiveDiffCommentDraft('unmounted')).toBe(true)
  unmount()
  save.resolve(false)
  await older
  expect(hasActiveDiffCommentDraft('unmounted')).toBe(false)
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

it('sends each note with the code it was left on, wherever later edits move that code', async () => {
  const oldNote: DiffComment = {
    id: 'saved-without-code',
    worktreeId: 'w',
    filePath: 'src/app.ts',
    source: 'diff',
    lineNumber: 9,
    body: 'Drop this',
    createdAt: 1,
    side: 'modified'
  }
  const notes = [oldNote]
  const lines = ['    if (open) {', '        count += 1', '    }', '', 'const LIMIT = 5000']
  const initialProps: UseDiffCommentDraftZoneArgs = {
    editor: createFakeEditor(lines),
    onCreateComment: async (submitted) => {
      notes.push(normalizeDiffComment({ ...oldNote, ...submitted, id: `note-${notes.length}` }))
      return true
    }
  }
  const { result, rerender } = renderHook(useDiffCommentDraftZone, { initialProps })

  act(() => result.current.onAddCommentClickRef.current({ lineNumber: 5, top: 0 }))
  await act(() => lastDraftCard().context.onSubmit('Make this a named constant'))
  act(() => result.current.onAddCommentClickRef.current({ startLine: 1, lineNumber: 3, top: 0 }))
  rerender({ ...initialProps, editor: createFakeEditor(['// header', '', ...lines]) })
  act(runFrames)
  await act(() => lastDraftCard().context.onSubmit('Extract this'))

  expect(formatDiffComments(notes)).toBe(`File: src/app.ts
Line: 9
User comment: "Drop this"

File: src/app.ts
Line: 5
Excerpt:
> const LIMIT = 5000
User comment: "Make this a named constant"

File: src/app.ts
Lines: 3-5
Excerpt:
>     if (open) {
>         count += 1
>     }
User comment: "Extract this"`)
})
