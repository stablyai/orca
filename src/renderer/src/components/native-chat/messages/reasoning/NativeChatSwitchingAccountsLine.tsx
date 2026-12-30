import { useMemo, type ReactNode } from 'react'
import { ArrowLeftRight } from 'lucide-react'
import { cn } from '@/lib/class-names'
import { NativeChatDividerRow } from '../../NativeChatDividerRow'
import type { NativeChatNoticeLook } from '#shared/native-chat/transcript/notices/native-chat-notice'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { getIntlLocaleForCopy } from '@/i18n/i18n'
import { formatUsageLimitResetClock } from '#shared/agent-session/failures/agent-session-usage-limit'
import { rowsBesideStreamedText } from '#shared/agent-session/view/structured-agent-session-streamed-text-rows'
import { structuredAgentLabel } from '@/lib/agent-session/launch/structured-agent-session-launch-label'
import { agentSessionFailureSentence } from '#shared/agent-session/failures/agent-session-failure-words'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '#shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionLatestTurn } from '#shared/agent-session/agent-session-wire'
import type { NativeChatSettledTurns } from '#shared/native-chat/transcript/turns/native-chat-turn-status'
import { structuredAgentTurnAnchors } from '#shared/native-chat/transcript/turns/native-chat-turn-membership'
import { sayAgentSessionFailureTranslated } from '@/lib/agent-session/failure-text/agent-session-failure-words-text'
import { useNativeChatHostSetupView } from '../../host-access/native-chat-host-setup'
import { useNativeChatOrcaStopView } from '../notices/native-chat-orca-stop-context'

/** While another saved account may take a usage-limit turn over, a divider under it says so, where
 *  "Moved to" lands next; hovering reads the limit and its reset. `children` stand in for it while it
 *  has nothing to say, and always where `agent` is null (a subagent's sheet). */
export function NativeChatSwitchingAccountsLine({
  agent,
  children
}: {
  agent: string | null
  children?: ReactNode
}) {
  const t = useTranslate()
  const cut = useNativeChatOrcaStopView().usageLimitSwitchHold
  if (!cut || agent === null) {
    return children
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

/** No Failed bar for a turn another account may still take over, or a refused one the chat got past. */
export function useNativeChatHeldSettledTurns(
  settledTurns: NativeChatSettledTurns | undefined,
  items: readonly AgentJournalRenderItem[] | undefined,
  submissions: readonly AgentJournalSubmission[] | undefined,
  latestTurn: AgentSessionLatestTurn | null | undefined
): NativeChatSettledTurns | undefined {
  const held = useNativeChatOrcaStopView().usageLimitSwitchHold?.turnItemId
  const refused = useNativeChatHostSetupView()?.refusedModels?.quietTurns
  // Anchors never read reply text, so a streaming reply keeps the memo.
  const rows = items ? rowsBesideStreamedText(items) : undefined
  return useMemo(() => {
    const quiet = [...(held ? [held] : []), ...(refused ?? [])]
    if (quiet.length === 0 || !rows || !settledTurns) {
      return settledTurns
    }
    const anchors = structuredAgentTurnAnchors(rows, submissions, latestTurn)
    const shown = new Map(settledTurns)
    for (const turn of quiet) {
      const anchor = anchors.get(turn)
      if (anchor && shown.get(anchor)) {
        shown.set(anchor, null)
      }
    }
    return shown
  }, [held, refused, rows, submissions, latestTurn, settledTurns])
}

/** An automatic account switch across the transcript: shimmering while Orca switches, then where
 *  the chat moved, in the same place. `wrap` puts the label inside a hover target. */
function NativeChatAutomaticSwitchDivider({
  label,
  running = false,
  wrap
}: {
  label: string
  running?: boolean
  wrap?: (content: ReactNode) => ReactNode
}): React.JSX.Element {
  const content = (
    <>
      <ArrowLeftRight aria-hidden className="size-3 shrink-0" />
      <span
        className={cn(
          'min-w-0 text-pretty text-center [overflow-wrap:anywhere]',
          running && 'shimmer shimmer-steps-30 motion-reduce:animate-none'
        )}
      >
        {label}
      </span>
    </>
  )
  return <NativeChatDividerRow label={label}>{wrap ? wrap(content) : content}</NativeChatDividerRow>
}

export function NativeChatAutomaticSwitchRow({
  look
}: {
  look: Extract<NativeChatNoticeLook, { kind: 'automatic-switch' }>
}): React.JSX.Element {
  const t = useTranslate()
  const label =
    look.from === undefined
      ? t('components.native-chat.notices.automaticSwitchMoved', 'Moved to {{account}}', {
          account: look.to
        })
      : t(
          'components.native-chat.notices.automaticSwitchOnwardMoved',
          '{{from}} is signed out. Switched to {{to}}',
          { from: look.from, to: look.to }
        )
  return <NativeChatAutomaticSwitchDivider label={label} />
}
