import type { TerminalFocusNavigationCoalescer } from '../../terminal/focus/terminal-focus-navigation-coalescer'

/** Selects an open chat's tab in turn with terminal focuses; false when its tab is not open, no window
 *  took it, or a newer focus request won. */
export async function focusOpenChatTab(
  navigations: TerminalFocusNavigationCoalescer,
  chat: {
    sessionId: string
    isOpen: () => boolean
    /** True when a window took the request. */
    show: () => boolean
    assertCallerActive?: () => void
  }
): Promise<boolean> {
  // A closed chat must not cancel a pending focus it would never claim.
  if (!chat.isOpen()) {
    return false
  }
  return navigations.run({
    key: chat.sessionId,
    resolveSuperseded: () => false,
    run: async (ctx) => {
      if (!ctx.isCurrent() || !chat.isOpen()) {
        return false
      }
      chat.assertCallerActive?.()
      return chat.show() && ctx.isCurrent()
    }
  })
}
