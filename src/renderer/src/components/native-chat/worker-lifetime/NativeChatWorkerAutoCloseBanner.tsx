import { useMemo } from 'react'
import { useWorkerAutoClose } from '@/runtime/agent-orchestration/worker-auto-close'
import { useTranslate } from '@/i18n/use-translate'
import { PaneTopBanner } from '../../terminal-pane/appearance/pane-top-banner/PaneTopWarningBanner'
import { workerAutoCloseBannerProps } from '../../terminal-pane/worker-lifetime/worker-auto-close-banner'
import type { NativeChatStructuredViewProps } from '../native-chat-view-types'
import { chatPaneKey } from '../../../../../shared/agent-session/view/structured-agent-session-projection'

/** A temporary orchestration worker chat's banner, as a terminal worker shows it, above the messages. */
export function NativeChatWorkerAutoCloseBanner({
  pane: { sessionId, target: chatTarget, isVisible },
  phase
}: {
  pane: Pick<NativeChatStructuredViewProps, 'sessionId' | 'target' | 'isVisible'>
  phase: 'starting' | 'ready' | null
}): React.JSX.Element | null {
  const t = useTranslate()
  const environmentId = chatTarget.kind === 'local' ? null : (chatTarget.environmentId ?? null)
  const target = useMemo(
    () =>
      environmentId !== null
        ? { kind: 'environment' as const, environmentId }
        : { kind: 'local' as const },
    [environmentId]
  )
  const subject = useMemo(() => ({ sessionId }), [sessionId])
  const { state, nowMs, keepOpen } = useWorkerAutoClose(
    target,
    subject,
    chatPaneKey(sessionId),
    isVisible
  )
  const staleStop = phase !== null && state?.kept === false && state.stopped
  const banner = workerAutoCloseBannerProps(
    staleStop ? null : state,
    nowMs,
    keepOpen,
    t,
    environmentId
  )
  // In flow, so messages start below it. Not `font-sans`: chat maps that to its font, which can be monospace.
  // px-2 lines it up with the chat's pane header, which has no floating controls to clear.
  return banner ? (
    <PaneTopBanner {...banner} className="shrink-0 px-2 font-(family-name:--font-sans)" />
  ) : null
}
