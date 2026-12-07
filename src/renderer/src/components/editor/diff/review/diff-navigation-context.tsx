import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import type { editor } from 'monaco-editor'
import { installMonacoDiffChangeNavigationShortcut } from '../../commands/editor-shortcuts'

export type CustomDiffNavigator = {
  changeCount: number
  goToPreviousDiff: () => void
  goToNextDiff: () => void
}

export type DiffEditorRegistrationContextValue = {
  registerDiffEditor: (editor: editor.IStandaloneDiffEditor) => void
  unregisterDiffEditor: (editor: editor.IStandaloneDiffEditor) => void
  registerCustomDiffNavigator: (navigator: CustomDiffNavigator) => void
  unregisterCustomDiffNavigator: (navigator: CustomDiffNavigator) => void
}

export type DiffNavigationContextValue = {
  goToPreviousDiff: () => void
  goToNextDiff: () => void
  changeCount: number
}

const noop = (): void => {}

// Separate registration from counts so diff recomputation rerenders header controls without waking Monaco consumers.
const DiffEditorRegistrationContext = createContext<DiffEditorRegistrationContextValue>({
  registerDiffEditor: noop,
  unregisterDiffEditor: noop,
  registerCustomDiffNavigator: noop,
  unregisterCustomDiffNavigator: noop
})

const DiffNavigationContext = createContext<DiffNavigationContextValue>({
  goToPreviousDiff: noop,
  goToNextDiff: noop,
  changeCount: 0
})

function countChanges(diffEditor: editor.IStandaloneDiffEditor): number {
  return diffEditor.getLineChanges()?.length ?? 0
}

export function DiffNavigationProvider({
  children
}: {
  children: React.ReactNode
}): React.JSX.Element {
  const editorRef = useRef<editor.IStandaloneDiffEditor | null>(null)
  const customNavigatorRef = useRef<CustomDiffNavigator | null>(null)
  const updateSubRef = useRef<{ dispose: () => void } | null>(null)
  // Share the registered editor across header buttons and F7/Shift+F7 shortcuts.
  const shortcutCleanupRef = useRef<(() => void) | null>(null)
  // Use state so sibling header controls repaint when diff computation changes their enabled state.
  const [changeCount, setChangeCount] = useState(0)

  const registerDiffEditor = useCallback((diffEditor: editor.IStandaloneDiffEditor) => {
    customNavigatorRef.current = null
    editorRef.current = diffEditor
    updateSubRef.current?.dispose()
    updateSubRef.current = diffEditor.onDidUpdateDiff(() => {
      // Ignore stale editor callbacks after a fast registration swap.
      if (editorRef.current === diffEditor) {
        setChangeCount(countChanges(diffEditor))
      }
    })
    shortcutCleanupRef.current?.()
    shortcutCleanupRef.current = installMonacoDiffChangeNavigationShortcut(diffEditor)
    setChangeCount(countChanges(diffEditor))
  }, [])

  const unregisterDiffEditor = useCallback((diffEditor: editor.IStandaloneDiffEditor) => {
    // A stale disposal must not clear a newly registered replacement editor.
    if (editorRef.current !== diffEditor) {
      return
    }
    updateSubRef.current?.dispose()
    updateSubRef.current = null
    shortcutCleanupRef.current?.()
    shortcutCleanupRef.current = null
    editorRef.current = null
    setChangeCount(0)
  }, [])

  const registerCustomDiffNavigator = useCallback((navigator: CustomDiffNavigator) => {
    updateSubRef.current?.dispose()
    updateSubRef.current = null
    shortcutCleanupRef.current?.()
    shortcutCleanupRef.current = null
    editorRef.current = null
    customNavigatorRef.current = navigator
    setChangeCount(navigator.changeCount)
  }, [])

  const unregisterCustomDiffNavigator = useCallback((navigator: CustomDiffNavigator) => {
    if (customNavigatorRef.current !== navigator) {
      return
    }
    customNavigatorRef.current = null
    setChangeCount(0)
  }, [])

  const goToPreviousDiff = useCallback(() => {
    if (customNavigatorRef.current) {
      customNavigatorRef.current.goToPreviousDiff()
      return
    }
    editorRef.current?.goToDiff('previous')
  }, [])

  const goToNextDiff = useCallback(() => {
    if (customNavigatorRef.current) {
      customNavigatorRef.current.goToNextDiff()
      return
    }
    editorRef.current?.goToDiff('next')
  }, [])

  useEffect(() => {
    return () => {
      updateSubRef.current?.dispose()
      updateSubRef.current = null
      shortcutCleanupRef.current?.()
      shortcutCleanupRef.current = null
      customNavigatorRef.current = null
    }
  }, [])

  const registrationValue = useMemo(
    () => ({
      registerDiffEditor,
      unregisterDiffEditor,
      registerCustomDiffNavigator,
      unregisterCustomDiffNavigator
    }),
    [
      registerDiffEditor,
      unregisterDiffEditor,
      registerCustomDiffNavigator,
      unregisterCustomDiffNavigator
    ]
  )
  const navigationValue = useMemo(
    () => ({
      goToPreviousDiff,
      goToNextDiff,
      changeCount
    }),
    [goToPreviousDiff, goToNextDiff, changeCount]
  )

  return (
    <DiffEditorRegistrationContext.Provider value={registrationValue}>
      <DiffNavigationContext.Provider value={navigationValue}>
        {children}
      </DiffNavigationContext.Provider>
    </DiffEditorRegistrationContext.Provider>
  )
}

export function useDiffEditorRegistration(): DiffEditorRegistrationContextValue {
  return useContext(DiffEditorRegistrationContext)
}

export function useDiffNavigation(): DiffNavigationContextValue {
  return useContext(DiffNavigationContext)
}
