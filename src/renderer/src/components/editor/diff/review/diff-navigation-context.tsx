import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react'
import type { editor } from 'monaco-editor'
import { installMonacoDiffChangeNavigationShortcut } from '../../commands/editor-shortcuts'
import {
  DiffNavigationRegistry,
  type CustomDiffNavigator,
  type DiffNavigationDirection,
  type DiffNavigationRegistrationOptions,
  type DiffNavigationTargetId
} from './diff-navigation-registry'

export type {
  CustomDiffNavigator,
  DiffNavigationDirection,
  DiffNavigationRegistrationOptions
} from './diff-navigation-registry'

export type DiffEditorRegistrationContextValue = {
  registerDiffEditor: (
    editor: editor.IStandaloneDiffEditor,
    options?: DiffNavigationRegistrationOptions
  ) => void
  unregisterDiffEditor: (editor: editor.IStandaloneDiffEditor) => void
  registerCustomDiffNavigator: (
    navigator: CustomDiffNavigator,
    options?: DiffNavigationRegistrationOptions
  ) => void
  unregisterCustomDiffNavigator: (navigator: CustomDiffNavigator) => void
  navigateFromDiffTarget: (
    target: DiffNavigationTargetId,
    direction: DiffNavigationDirection
  ) => boolean
}

export type DiffNavigationContextValue = {
  goToPreviousDiff: () => void
  goToNextDiff: () => void
  changeCount: number
}

const noop = (): void => {}
const noopNavigate = (): boolean => false

// Separate registration from counts so diff recomputation rerenders header controls without waking Monaco consumers.
const DiffEditorRegistrationContext = createContext<DiffEditorRegistrationContextValue>({
  registerDiffEditor: noop,
  unregisterDiffEditor: noop,
  registerCustomDiffNavigator: noop,
  unregisterCustomDiffNavigator: noop,
  navigateFromDiffTarget: noopNavigate
})

const DiffNavigationContext = createContext<DiffNavigationContextValue>({
  goToPreviousDiff: noop,
  goToNextDiff: noop,
  changeCount: 0
})

export function DiffNavigationProvider({
  children
}: {
  children: React.ReactNode
}): React.JSX.Element {
  // Use state so sibling header controls repaint when diff computation changes their enabled state.
  const [changeCount, setChangeCount] = useState(0)
  const [registry] = useState(
    () =>
      new DiffNavigationRegistry({
        onChangeCountChange: setChangeCount,
        installMonacoShortcut: (diffEditor, onNavigate) => {
          const getContainer = diffEditor.getContainerDomNode
          if (!getContainer) {
            return noop
          }
          return installMonacoDiffChangeNavigationShortcut(
            {
              getContainerDomNode: () => getContainer.call(diffEditor),
              goToDiff: (target) => diffEditor.goToDiff(target)
            },
            onNavigate
          )
        }
      })
  )

  const registerDiffEditor = useCallback(
    (diffEditor: editor.IStandaloneDiffEditor, options?: DiffNavigationRegistrationOptions) => {
      registry.registerDiffEditor(diffEditor, options)
    },
    [registry]
  )

  const unregisterDiffEditor = useCallback(
    (diffEditor: editor.IStandaloneDiffEditor) => {
      registry.unregisterDiffEditor(diffEditor)
    },
    [registry]
  )

  const registerCustomDiffNavigator = useCallback(
    (navigator: CustomDiffNavigator, options?: DiffNavigationRegistrationOptions) => {
      registry.registerCustomDiffNavigator(navigator, options)
    },
    [registry]
  )

  const unregisterCustomDiffNavigator = useCallback(
    (navigator: CustomDiffNavigator) => {
      registry.unregisterCustomDiffNavigator(navigator)
    },
    [registry]
  )

  const navigateFromDiffTarget = useCallback(
    (target: DiffNavigationTargetId, direction: DiffNavigationDirection): boolean => {
      if (registry.getTotalChangeCount() === 0) {
        return false
      }
      registry.navigate(direction, target)
      return true
    },
    [registry]
  )

  const goToPreviousDiff = useCallback(() => {
    registry.navigate('previous')
  }, [registry])

  const goToNextDiff = useCallback(() => {
    registry.navigate('next')
  }, [registry])

  useEffect(() => {
    return () => {
      registry.dispose()
    }
  }, [registry])

  const registrationValue = useMemo(
    () => ({
      registerDiffEditor,
      unregisterDiffEditor,
      registerCustomDiffNavigator,
      unregisterCustomDiffNavigator,
      navigateFromDiffTarget
    }),
    [
      registerDiffEditor,
      unregisterDiffEditor,
      registerCustomDiffNavigator,
      unregisterCustomDiffNavigator,
      navigateFromDiffTarget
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
