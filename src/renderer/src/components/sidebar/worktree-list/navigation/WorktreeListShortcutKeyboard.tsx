import React, { createContext, useContext } from 'react'
import { useWorktreeListKeyboardNavigation } from './use-keyboard'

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

export function useWorktreeListShortcuts() {
  const navigation = useContext(KeyboardContext)
  if (!navigation) {
    throw new Error('Worktree viewport requires WorktreeListShortcutKeyboard')
  }
  return navigation
}
