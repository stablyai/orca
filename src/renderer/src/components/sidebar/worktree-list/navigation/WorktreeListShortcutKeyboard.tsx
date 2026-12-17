import React, { createContext, useContext, useLayoutEffect } from 'react'
import { useWorktreeListKeyboardNavigation, type KeyboardViewport } from './use-keyboard'

const KeyboardContext = createContext<ReturnType<typeof useWorktreeListKeyboardNavigation> | null>(
  null
)

/** One shortcut and repeat owner, even when the list suspends or shows Retry. */
export function WorktreeListShortcutKeyboard({
  children,
  onPendingFocus
}: {
  children: React.ReactNode
  onPendingFocus?: () => void
}): React.JSX.Element {
  const navigation = useWorktreeListKeyboardNavigation(onPendingFocus)
  return <KeyboardContext.Provider value={navigation}>{children}</KeyboardContext.Provider>
}

export function useKeyboardViewport(viewport: KeyboardViewport) {
  const navigation = useContext(KeyboardContext)
  if (!navigation) {
    throw new Error('Worktree viewport requires WorktreeListShortcutKeyboard')
  }
  const { setViewport } = navigation
  useLayoutEffect(() => {
    setViewport(viewport)
    return () => setViewport(null)
  }, [setViewport, viewport])
  return navigation
}
