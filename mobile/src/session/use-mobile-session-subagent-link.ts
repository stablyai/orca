import { useCallback, useMemo } from 'react'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useRouteShown } from '../navigation/route-shown'
import { useSessionRouteRequest } from './use-session-route-request'
import { SESSION_PANE_INTENT_PARAM, decodeSubagentRouteId } from './session-pane-intent'
import type { SubagentTranscriptRequest } from './native-chat/subagent-transcript-request'

/** A worktree-list tap's sheet request, whether this screen is shown, and its unavailable toast. */
export type MobileSessionSubagentLink = {
  request: SubagentTranscriptRequest | null
  /** The newest route intent, with a subagent or not; a newer one ends an earlier request. */
  intentId: string | null
  shown: boolean
  showUnavailable: () => void
}

/** One request per worktree-list tap, named by the pane intent that delivered it. */
export function useMobileSessionSubagentLink(
  showToast: (message: string) => void
): MobileSessionSubagentLink {
  const arrival = useSessionRouteRequest('subagent', SESSION_PANE_INTENT_PARAM, 'paneKey')
  const shown = useRouteShown()
  const t = useMobileTranslation()
  const request = useMemo((): SubagentTranscriptRequest | null => {
    const childId = decodeSubagentRouteId(arrival?.value ?? '')
    return childId !== null && arrival?.intent
      ? { intentId: arrival.intent, childId, paneKey: arrival.pane }
      : null
  }, [arrival])
  const showUnavailable = useCallback(
    () =>
      showToast(t('chat.subagentGroup.transcriptUnavailable', 'Subagent transcript unavailable')),
    [showToast, t]
  )
  const intentId = arrival?.intent ?? null
  return useMemo(
    () => ({ request, intentId, shown, showUnavailable }),
    [request, intentId, shown, showUnavailable]
  )
}
