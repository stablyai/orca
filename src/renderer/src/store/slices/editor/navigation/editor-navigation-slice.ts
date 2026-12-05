import { detectLanguage } from '../../../../../../shared/editor-language/editor-language-detect'
import { getRelativePathInsideRoot } from '@/lib/path'
import type { AppState } from '../../../types'
import type { EditorGet, EditorSet } from '../types/editor-set-get'
import type { OpenFile } from '../types/open-file'
import { getOpenedEditFileIdAfterOpen } from '../file-ids/editor-file-ids'
import { scheduleEditorLineReveal } from '../focus/editor-focus-reveal'
import {
  EMPTY_EDITOR_NAVIGATION_STACK,
  stepEditorNavigation,
  recordEditorNavigation,
  updateEditorNavigationPosition
} from './editor-navigation-history'
import { readEditorNavigationPosition } from './editor-navigation-live-position'
import type {
  EditorNavigateToOptions,
  EditorNavigationSlice,
  EditorNavigationTargetFile
} from './editor-navigation-types'

function navigationFile(
  state: AppState,
  worktreeId: string,
  path: string,
  override?: EditorNavigationTargetFile
): Omit<OpenFile, 'id' | 'isDirty'> {
  const existing = state.openFiles.find(
    (file) => file.mode === 'edit' && file.worktreeId === worktreeId && file.filePath === path
  )
  const root = state.getKnownWorktreeById?.(worktreeId)?.path
  const relativePath = (root && getRelativePathInsideRoot(path, root)) || path
  const existingWithoutId = existing
    ? (() => {
        const { id: _id, isDirty: _isDirty, ...file } = existing
        return file
      })()
    : {}
  return {
    relativePath,
    language: detectLanguage(path),
    ...existingWithoutId,
    ...override,
    filePath: path,
    worktreeId,
    mode: 'edit'
  }
}

function recordNavigation(
  get: EditorGet,
  worktreeId: string,
  path: string,
  options: EditorNavigateToOptions,
  position: { lineNumber: number; column: number }
): void {
  if (options.fromHistory) {
    return
  }
  get().recordEditorNavigation(worktreeId, path, position, {
    intentional: options.intentional ?? true
  })
}

function navigateEditorHistory(
  get: EditorGet,
  set: EditorSet,
  direction: 'back' | 'forward',
  requestedWorktreeId?: string
): void {
  const worktreeId = requestedWorktreeId ?? get().activeWorktreeId
  if (!worktreeId) {
    return
  }
  const state = get()
  const currentStack =
    state.editorNavigationHistoryByWorktree[worktreeId] ?? EMPTY_EDITOR_NAVIGATION_STACK
  const activeFileId =
    worktreeId === state.activeWorktreeId
      ? state.activeFileId
      : state.activeFileIdByWorktree[worktreeId]
  const activeFile = state.openFiles.find((file) => file.id === activeFileId)
  const activeGroupId = state.activeGroupIdByWorktree[worktreeId]
  const activeTabId = state.groupsByWorktree[worktreeId]?.find(
    (group) => group.id === activeGroupId
  )?.activeTabId
  const livePosition = activeFile
    ? readEditorNavigationPosition(worktreeId, activeFile.id, activeTabId ?? activeFile.id)
    : null
  const currentEntry = currentStack.entries[currentStack.navIndex]
  const step = stepEditorNavigation(
    currentStack,
    direction,
    activeFile?.mode === 'edit'
      ? (livePosition ??
          (currentEntry ? { path: activeFile.filePath, position: currentEntry.position } : null))
      : null
  )
  if (step.stack !== currentStack) {
    set((latest) => ({
      editorNavigationHistoryByWorktree: {
        ...latest.editorNavigationHistoryByWorktree,
        [worktreeId]: step.stack
      }
    }))
  }
  if (!step.target) {
    return
  }
  const destination = step.target
  const targetIndex = step.stack.navIndex
  get().navigateTo(worktreeId, destination.path, destination.position, {
    fromHistory: true,
    canApply: () => {
      const current = get().editorNavigationHistoryByWorktree[worktreeId]
      return (
        current?.navIndex === targetIndex && current.entries[targetIndex]?.path === destination.path
      )
    }
  })
}

export function createEditorNavigationSlice(set: EditorSet, get: EditorGet): EditorNavigationSlice {
  return {
    editorNavigationHistoryByWorktree: {},

    recordEditorNavigation: (worktreeId, path, position, options) =>
      set((state) => {
        const current =
          state.editorNavigationHistoryByWorktree[worktreeId] ?? EMPTY_EDITOR_NAVIGATION_STACK
        const next = recordEditorNavigation(current, path, position, options)
        return next === current
          ? state
          : {
              editorNavigationHistoryByWorktree: {
                ...state.editorNavigationHistoryByWorktree,
                [worktreeId]: next
              }
            }
      }),

    updateEditorNavigationPosition: (worktreeId, path, position) =>
      set((state) => {
        const current = state.editorNavigationHistoryByWorktree[worktreeId]
        if (!current) {
          return state
        }
        const next = updateEditorNavigationPosition(current, path, position)
        return next === current
          ? state
          : {
              editorNavigationHistoryByWorktree: {
                ...state.editorNavigationHistoryByWorktree,
                [worktreeId]: next
              }
            }
      }),

    navigateTo: (worktreeId, path, position, options = {}) => {
      const state = get()
      const file = navigationFile(state, worktreeId, path, options.file)
      const existingFileId =
        options.fileId ??
        state.openFiles.find(
          (candidate) =>
            candidate.mode === 'edit' &&
            candidate.worktreeId === worktreeId &&
            candidate.filePath === path
        )?.id
      if (options.open === false) {
        if (!existingFileId) {
          return null
        }
        recordNavigation(get, worktreeId, path, options, position)
        options.beforeOpen?.(existingFileId)
        if (options.reveal !== false) {
          scheduleEditorLineReveal(
            get,
            path,
            position.lineNumber,
            position.column,
            existingFileId,
            {
              viewStateId: options.viewStateId,
              matchLength: options.matchLength,
              beforePublish: options.beforePublish,
              onApplied: options.onApplied,
              canApply: options.canApply ? () => options.canApply?.() !== false : undefined
            }
          )
        }
        return { fileId: existingFileId, result: null }
      }

      const openOptions = { ...options.openOptions, skipEditorNavigationHistory: true }
      if (options.linkIntent !== undefined) {
        let recorded = false
        const recordOnce = (): void => {
          if (!recorded) {
            recorded = true
            recordNavigation(get, worktreeId, path, options, position)
          }
        }
        const result = get().openFileForLink(file, openOptions, options.linkIntent, (shown) => {
          options.onShown?.(shown)
          if (!shown) {
            return
          }
          recordOnce()
          options.beforeOpen?.(shown.fileId)
          if (options.reveal !== false) {
            scheduleEditorLineReveal(
              get,
              path,
              position.lineNumber,
              position.column,
              shown.fileId,
              {
                viewStateId: options.viewStateId ?? shown.viewStateId,
                matchLength: options.matchLength,
                beforePublish: options.beforePublish,
                onApplied: options.onApplied,
                canApply: options.canApply ? () => options.canApply?.(shown) !== false : undefined
              }
            )
          }
        })
        if (result) {
          recordOnce()
        }
        return {
          fileId: result?.fileId ?? getOpenedEditFileIdAfterOpen(get(), path, worktreeId),
          result
        }
      }

      recordNavigation(get, worktreeId, path, options, position)
      const fileId = get().openFile(file, openOptions)
      options.beforeOpen?.(fileId)
      if (options.reveal !== false) {
        scheduleEditorLineReveal(get, path, position.lineNumber, position.column, fileId, {
          viewStateId: options.viewStateId,
          matchLength: options.matchLength,
          beforePublish: options.beforePublish,
          onApplied: options.onApplied,
          canApply: options.canApply ? () => options.canApply?.() !== false : undefined
        })
      }
      return { fileId, result: null }
    },

    goBackEditor: (worktreeId) => navigateEditorHistory(get, set, 'back', worktreeId),
    goForwardEditor: (worktreeId) => navigateEditorHistory(get, set, 'forward', worktreeId)
  }
}
