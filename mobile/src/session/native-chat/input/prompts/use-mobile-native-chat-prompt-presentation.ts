import { useCallback, useMemo } from 'react'
import type { MobileNativeChatAnsweredPrompt } from '../../composer/delivery/mobile-native-chat-send'
import type { MobileChatPermission } from './mobile-native-chat-permission'
import { useMobileNativeChatPromptDismiss } from './use-mobile-native-chat-prompt-dismiss'

// Hide/collapse terminal cards locally without changing host prompt status.
export function useMobileNativeChatPromptPresentation({
  permission,
  interactivePrompt,
  waitStartedAt,
  scopeKey,
  sessionKey,
  observing,
  respondPermission
}: {
  permission: MobileChatPermission | null
  /** What `permission` was read from, as the host published it. */
  interactivePrompt: string | undefined
  /** The host wait's start: identical prompts in separate waits are separate occurrences. */
  waitStartedAt: number | null
  scopeKey: string | null
  sessionKey: string | null
  observing: boolean
  respondPermission: (send: string, answers?: MobileNativeChatAnsweredPrompt) => Promise<boolean>
}) {
  const card = useMemo(
    () => (permission ? { kind: 'approval' as const, approval: permission } : null),
    [permission]
  )
  const {
    occurrenceKey: promptKey,
    showPrompt,
    collapsed,
    dismissPrompt,
    collapsePrompt,
    expandPrompt
  } = useMobileNativeChatPromptDismiss({
    kind: 'prompt',
    card,
    startedAt: waitStartedAt,
    scopeKey,
    sessionKey,
    observing
  })
  const respond = useCallback(
    async (send: string): Promise<boolean> => {
      const startupDialog = permission?.startupDialog
      // The choice is a bare key, which would answer whatever the terminal asks by the time it arrives.
      const accepted = await respondPermission(
        send,
        startupDialog
          ? { requireStartupDialog: startupDialog }
          : interactivePrompt
            ? { requireInteractivePrompt: interactivePrompt }
            : undefined
      )
      // A startup dialog stays up until the host settles it; the card keeps the composer locked meanwhile.
      if (accepted && !startupDialog) {
        dismissPrompt()
      }
      return accepted
    },
    [respondPermission, dismissPrompt, permission?.startupDialog, interactivePrompt]
  )
  return {
    occurrenceKey: promptKey === null ? null : JSON.stringify([scopeKey, sessionKey, promptKey]),
    permission: showPrompt || collapsed ? permission : null,
    collapsePrompt,
    collapsed: collapsed && permission ? { title: permission.title, expand: expandPrompt } : null,
    respondPermission: respond
  }
}
