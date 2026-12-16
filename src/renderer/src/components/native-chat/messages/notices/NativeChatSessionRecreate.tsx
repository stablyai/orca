import { useCallback, useId, useMemo, useState } from 'react'
import { RotateCcw } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { useNativeChatOrcaStopView } from './native-chat-orca-stop-context'
import { callStructuredAgentSession } from '@/runtime/native-chat/requests/structured-agent-session-call'
import { useStructuredAgentSessionHostCapabilityState } from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-capability'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { AgentJournalRenderItem } from '../../../../../../shared/agent-session/journal/agent-session-journal-types'
import { agentSessionLatestFailureLine } from '../../../../../../shared/agent-session/failures/agent-session-visible-failures'
import { rowsBesideStreamedText } from '../../../../../../shared/agent-session/view/structured-agent-session-streamed-text-rows'
import {
  AGENT_SESSION_PROVIDER_RECREATED_PRESENTATION,
  AGENT_SESSION_RECREATE_PROVIDER_SESSION_RUNTIME_CAPABILITY,
  agentSessionProviderSessionRecreatable,
  isAgentSessionRecreateFailureKind,
  type AgentSessionRecreateProviderSessionResult
} from '../../../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-recreate'

export type NativeChatSessionRecreate = {
  /** The one failure row that offers Recreate session; null when none does. */
  rowId: string | null
  pending: boolean
  recreate: () => void
}

/** The newest failure since the last successful turn, when it left the saved session unreachable
 *  and no recreate has answered it yet. */
function recreatableFailureRowId(items: readonly AgentJournalRenderItem[]): string | null {
  const { line } = agentSessionLatestFailureLine(items)
  if (!line || !isAgentSessionRecreateFailureKind(line.fact.kind)) {
    return null
  }
  const recreated = items.some(
    (item) =>
      item.sequence > line.sequence &&
      item.body.kind === 'status' &&
      item.body.presentation === AGENT_SESSION_PROVIDER_RECREATED_PRESENTATION
  )
  if (recreated) {
    return null
  }
  return items.find((item) => item.sequence === line.sequence)?.itemId ?? null
}

function refusalText(result: AgentSessionRecreateProviderSessionResult | null): string {
  if (result?.outcome === 'refused' && result.reason === 'busy') {
    return translate(
      'components.native-chat.sessionRecreate.busy',
      'Couldn’t start a new session while the agent is still working. Try again when it stops.'
    )
  }
  if (result?.outcome === 'refused' && result.reason === 'noAccount') {
    return translate(
      'components.native-chat.sessionRecreate.noAccount',
      'Couldn’t start a new session: no signed-in account was found. Sign in, then try again.'
    )
  }
  return translate(
    'components.native-chat.sessionRecreate.failed',
    'Couldn’t start a new session. Try again.'
  )
}

export function useNativeChatSessionRecreate(input: {
  target: RuntimeClientTarget
  sessionId: string
  agent: string
  journalItems: readonly AgentJournalRenderItem[]
  focusComposer: () => void
}): NativeChatSessionRecreate {
  const { target, sessionId, agent, focusComposer } = input
  const capability = useStructuredAgentSessionHostCapabilityState(
    target,
    AGENT_SESSION_RECREATE_PROVIDER_SESSION_RUNTIME_CAPABILITY
  )
  const rows = rowsBesideStreamedText(input.journalItems)
  const failureRowId = useMemo(() => recreatableFailureRowId(rows), [rows])
  const [pending, setPending] = useState(false)
  // Hides the button until the host's recreate row reaches this journal view.
  const [recreatedRowId, setRecreatedRowId] = useState<string | null>(null)
  const offered =
    capability === 'supported' &&
    agentSessionProviderSessionRecreatable(agent) &&
    failureRowId !== null &&
    failureRowId !== recreatedRowId
  const rowId = offered ? failureRowId : null
  const recreate = useCallback((): void => {
    if (rowId === null || pending) {
      return
    }
    setPending(true)
    void callStructuredAgentSession<AgentSessionRecreateProviderSessionResult>(
      target,
      'agentSession.recreateProviderSession',
      { sessionId }
    )
      .catch(() => null)
      .then((result) => {
        if (result?.outcome === 'recreated') {
          setRecreatedRowId(rowId)
          focusComposer()
        } else {
          toast.error(refusalText(result))
        }
      })
      .finally(() => setPending(false))
  }, [rowId, pending, target, sessionId, focusComposer])
  return useMemo(() => ({ rowId, pending, recreate }), [rowId, pending, recreate])
}

/** Failure words for the row that offers Recreate session, pointing at the button instead of a new chat. */
export function nativeChatSessionRecreateNoticeText(
  kind: string,
  t: ReturnType<typeof useTranslate>
): string | null {
  if (kind === 'savedConversationMissing') {
    return t(
      'components.native-chat.sessionRecreate.savedConversationMissing',
      "Claude couldn't find this chat's saved conversation. Recreate the session to continue with your current sign-in; your next message brings the earlier conversation along."
    )
  }
  if (kind === 'historyInOtherAccount') {
    return t(
      'components.native-chat.sessionRecreate.historyInOtherAccount',
      "This chat's history is in another Claude account. Switch back to that account, or recreate the session to continue with your current sign-in; your next message brings the earlier conversation along."
    )
  }
  return null
}

export function NativeChatSessionRecreateButton({
  rowId
}: {
  rowId: string | undefined
}): React.JSX.Element | null {
  const t = useTranslate()
  const explanationId = useId()
  const recreate = useNativeChatOrcaStopView().sessionRecreate
  if (!recreate || rowId === undefined || recreate.rowId !== rowId) {
    return null
  }
  const explanation = t(
    'components.native-chat.sessionRecreate.explanation',
    'Starts a new session with your current Claude sign-in. Your next message sends the earlier conversation as context.'
  )
  return (
    <>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            type="button"
            variant="outline-strong"
            size="toolbar"
            aria-describedby={explanationId}
            disabled={recreate.pending}
            onClick={recreate.recreate}
          >
            <RotateCcw className="size-3.5" />
            {t('components.native-chat.sessionRecreate.recreate', 'Recreate session')}
          </Button>
        </TooltipTrigger>
        <TooltipContent side="top" sideOffset={4}>
          {explanation}
        </TooltipContent>
      </Tooltip>
      <span id={explanationId} className="sr-only">
        {explanation}
      </span>
    </>
  )
}
