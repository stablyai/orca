import { useMemo } from 'react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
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
import { NativeChatAutomaticSwitchDivider } from '../notices/NativeChatAutomaticSwitchRow'

/** While another saved account may take a usage-limit turn over, a divider under it says so, where
 *  "Moved to" lands next; hovering reads the limit and its reset. */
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
    <div data-native-chat-turn-activity="true" aria-live="polite" aria-atomic="true">
      <NativeChatAutomaticSwitchDivider
        running
        label={t(
          'components.native-chat.status.switchingAccounts',
          '{{agent}} hit its usage limit · switching accounts…',
          { agent: agentName }
        )}
        wrap={(content) => (
          <Tooltip>
            <TooltipTrigger asChild>
              <span
                tabIndex={0}
                className="inline-flex min-w-0 items-center gap-1 rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                {content}
              </span>
            </TooltipTrigger>
            <TooltipContent side="top" sideOffset={6} className="max-w-sm break-words">
              {limit}
            </TooltipContent>
          </Tooltip>
        )}
      />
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
