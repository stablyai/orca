import { useState } from 'react'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import type { MobileWebShellUpdateNotice } from '../session/mobile-web-shell-session-contract'

export function useShellRouteNotice({
  sessionId,
  updateNotice,
  notice
}: {
  sessionId: string | null
  updateNotice: MobileWebShellUpdateNotice | null
  notice?: string
}) {
  const t = useMobileTranslation()
  const [dismissedFor, setDismissedFor] = useState<string | null>(null)
  if (sessionId === null || dismissedFor === sessionId) {
    return null
  }
  const dismiss = () => setDismissedFor(sessionId)
  if (updateNotice === 'update-failed') {
    return {
      message: t(
        'webShell.updateFailedCachedVersion',
        "Couldn't download the latest app from this host. Showing the last version that worked."
      ),
      tone: 'failure' as const,
      dismiss
    }
  }
  return notice ? { message: notice, tone: 'notice' as const, dismiss } : null
}
