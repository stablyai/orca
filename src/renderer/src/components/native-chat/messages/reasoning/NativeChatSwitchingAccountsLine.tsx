import { useMemo } from 'react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { useTranslate } from '@/i18n/use-translate'
import { getIntlLocaleForCopy } from '@/i18n/i18n'
import { formatUsageLimitResetClock } from '../../../../../../shared/agent-session/failures/agent-session-usage-limit'
import { rowsBesideStreamedText } from '../../../../../../shared/agent-session/view/structured-agent-session-streamed-text-rows'
import { structuredAgentLabel } from '@/lib/agent-session/launch/structured-agent-session-launch-label'
import { agentSessionFailureSentence } from '../../../../../../shared/agent-session/failures/agent-session-failure-words'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../../../../../../shared/agent-session/journal/agent-session-journal-types'
import type { NativeChatSettledTurns } from '../../../../../../shared/native-chat/transcript/turns/native-chat-turn-status'
import { structuredAgentTurnAnchors } from '../../../../../../shared/native-chat/transcript/turns/native-chat-turn-membership'
import { sayAgentSessionFailureTranslated } from '../notices/agent-session-failure-words-text'
import { useNativeChatOrcaStopView } from '../notices/native-chat-orca-stop-context'

/** While another saved account may take a usage-limit turn over, the line under it says so, as a
 *  provider retry does; hovering reads the limit and its reset. */
export function NativeChatSwitchingAccountsLine({ agent }: { agent: string }) {
  const t = useTranslate()
  const cut = useNativeChatOrcaStopView().usageLimitSwitchHold
  if (!cut) {
    return null
  }
  const agentName = structuredAgentLabel(agent)
  const limit = agentSessionFailureSentence(
    {
      kind: 'usageLimitReached',
      ...(cut.resetsAt !== undefined ? { usageLimit: { resetsAt: cut.resetsAt } } : {})
    },
    'row',
    {
      agentName,
      usageLimitReset: (at) =>
        formatUsageLimitResetClock(
          at,
          undefined,
          getIntlLocaleForCopy('components.native-chat.failureWords.usageLimitResetsAt')
        )
    },
    sayAgentSessionFailureTranslated
  )
  return (
    <div
      className="flex min-h-6 items-center gap-1.5 text-sm leading-relaxed text-chat-foreground-faint"
      data-native-chat-turn-activity="true"
      aria-live="polite"
      aria-atomic="true"
    >
      <Tooltip>
        <TooltipTrigger asChild>
          <span
            tabIndex={0}
            className="inline-flex min-w-0 max-w-full items-center gap-1.5 rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <LoadingSpinner className="size-4 shrink-0" />
            <span className="min-w-0 truncate text-chat-foreground">
              {t(
                'components.native-chat.status.switchingAccounts',
                '{{agent}} hit its usage limit · switching accounts…',
                { agent: agentName }
              )}
            </span>
          </span>
        </TooltipTrigger>
        <TooltipContent side="right" sideOffset={8} className="max-w-sm break-words">
          {limit}
        </TooltipContent>
      </Tooltip>
    </div>
  )
}

/** The held turn shows no Failed bar while another account may still take it over. */
export function useNativeChatHeldSettledTurns(
  settledTurns: NativeChatSettledTurns | undefined,
  items: readonly AgentJournalRenderItem[] | undefined,
  submissions: readonly AgentJournalSubmission[] | undefined
): NativeChatSettledTurns | undefined {
  const held = useNativeChatOrcaStopView().usageLimitSwitchHold?.turnItemId
  // Anchors never read reply text, so a streaming reply keeps the memo.
  const rows = items ? rowsBesideStreamedText(items) : undefined
  return useMemo(() => {
    const anchor = held && rows ? structuredAgentTurnAnchors(rows, submissions).get(held) : null
    return anchor && settledTurns?.get(anchor)
      ? new Map(settledTurns).set(anchor, null)
      : settledTurns
  }, [held, rows, submissions, settledTurns])
}
