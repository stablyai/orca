import { useCallback, useMemo, useState } from 'react'
import type { NativeChatForkWindowPreset } from './fork-window/native-chat-fork-window-choices'
import type {
  NativeChatWorktreeForkDialog,
  NativeChatWorktreeForkOpening
} from './use-native-chat-fork'

/** Which response the Fork window copies through, which menu item opened it, with which draft. */
export function useNativeChatWorktreeForkDialog(
  inFlight: { current: boolean },
  latestForkItemId: () => string | undefined
) {
  const [worktreeFork, setWorktreeFork] = useState<{
    throughItemId: string
    mode: NativeChatForkWindowPreset
    draft?: string
  } | null>(null)
  const openWorktreeFork = useCallback(
    (throughItemId: string, mode: NativeChatForkWindowPreset = 'worktree', draft?: string) => {
      // A fork already opening owns the chat's fork; a second dialog would start another.
      if (!inFlight.current) {
        setWorktreeFork({ throughItemId, mode, ...(draft ? { draft } : {}) })
      }
    },
    [inFlight]
  )
  const openWorktreeForkLatest = useCallback(
    (mode: NativeChatForkWindowPreset = 'worktree'): NativeChatWorktreeForkOpening => {
      if (inFlight.current) {
        return 'pending'
      }
      const throughItemId = latestForkItemId()
      if (!throughItemId) {
        return 'nothing'
      }
      openWorktreeFork(throughItemId, mode)
      return 'opened'
    },
    [inFlight, latestForkItemId, openWorktreeFork]
  )
  const worktreeForkDialog = useMemo<NativeChatWorktreeForkDialog | null>(
    () => (worktreeFork ? { ...worktreeFork, close: () => setWorktreeFork(null) } : null),
    [worktreeFork]
  )
  return { openWorktreeFork, openWorktreeForkLatest, worktreeForkDialog }
}
