import { afterEach, describe, expect, it, vi } from 'vitest'
import type { editor } from 'monaco-editor'
import {
  editorSelectionCache,
  editorViewStateCache,
  scrollTopCache
} from '../model-lifetime/retention/editor-view-state-cache'
import {
  installMonacoViewStateTracking,
  restoreMonacoViewState
} from './monaco-view-state-persistence'
import {
  recordEditorNavigation,
  EMPTY_EDITOR_NAVIGATION_STACK,
  updateEditorNavigationPosition,
  type EditorNavigationStack
} from '@/store/slices/editor/navigation/editor-navigation-history'

describe('Monaco navigation tracking suppression', () => {
  afterEach(() => {
    editorViewStateCache.clear()
    editorSelectionCache.clear()
    scrollTopCache.clear()
    vi.unstubAllGlobals()
  })

  it('does not record tab/model switches or viewState restoration as cursor navigation', () => {
    const cursorListeners: ((event: {
      position: { lineNumber: number; column: number }
    }) => void)[] = []
    const viewStateKey = 'tab-b'
    const modelUri = 'file:///b.ts'
    // SAFETY: this focused fake implements only the Monaco methods these functions call.
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: focused Monaco test double omits unrelated editor API
    const editorInstance = {
      getModel: () => ({ uri: { toString: () => modelUri } }),
      getPosition: () => ({ lineNumber: 1, column: 1 }),
      onDidChangeCursorPosition: (
        listener: (event: { position: { lineNumber: number; column: number } }) => void
      ) => {
        cursorListeners.push(listener)
        return { dispose: vi.fn() }
      },
      onDidScrollChange: () => ({ dispose: vi.fn() }),
      setScrollTop: vi.fn(),
      restoreViewState: () => {
        for (const listener of cursorListeners) {
          listener({ position: { lineNumber: 40, column: 3 } })
        }
      },
      focus: vi.fn()
    } as unknown as editor.IStandaloneCodeEditor
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      callback(0)
      return 1
    })

    let stack: EditorNavigationStack = recordEditorNavigation(
      recordEditorNavigation(EMPTY_EDITOR_NAVIGATION_STACK, 'a.ts', {
        lineNumber: 1,
        column: 1
      }),
      'b.ts',
      { lineNumber: 1, column: 1 }
    )
    installMonacoViewStateTracking({
      editorInstance,
      fileIdRef: { current: 'file-b' },
      viewStateKey,
      scrollThrottleTimerRef: { current: null },
      setEditorCursorLine: vi.fn(),
      onCursorPositionChange: (position, suppressed) => {
        if (!suppressed) {
          stack = updateEditorNavigationPosition(stack, 'b.ts', position)
        }
      }
    })
    const beforeRestore = stack
    scrollTopCache.set(viewStateKey, 10)

    restoreMonacoViewState(editorInstance, viewStateKey)
    expect(stack).toBe(beforeRestore)

    const afterOtherTab = updateEditorNavigationPosition(stack, 'a.ts', {
      lineNumber: 12,
      column: 2
    })
    expect(afterOtherTab).toBe(stack)

    for (const listener of cursorListeners) {
      listener({ position: { lineNumber: 8, column: 4 } })
    }
    expect(stack.entries).toHaveLength(2)
    expect(stack.entries[1].position).toEqual({ lineNumber: 8, column: 4 })
  })
})
