import { useContext } from 'react'
import { ArrowRight } from 'lucide-react'
import { BotChatSwitchScopeContext } from '@/components/bots/chats/bot-chat-switch'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { AgentVariantIcon } from '@/components/agent/icons/AgentVariantIcon'
import { useIntlLocale, useTranslate, type Translate } from '@/i18n/use-translate'
import { useNowSnapshot } from '@/lib/window-activity/use-now'
import { structuredAgentLabel } from '@/lib/agent-session/launch/structured-agent-session-launch-label'
import { launchSettingsAgent } from '#shared/agent-launch/cloud/cloud-chat-agent'
import { recomputeOn } from '@/lib/recompute-on'
import { useHostStructuredAgentsVersion } from '@/runtime/native-chat/agent-catalogs/use-host-structured-agent'
import {
  harnessSwitchModelLabel,
  type AgentSessionChangeSurface
} from '../../../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch'
import {
  getNativeChatMessageDay,
  getNativeChatMessageTimeFormatter
} from '../../../../../../shared/native-chat/transcript/messages/native-chat-message-time'
import type { NativeChatNoticeLook } from '../../../../../../shared/native-chat/transcript/notices/native-chat-notice'
import { NativeChatDividerRow } from '../../NativeChatDividerRow'

type HarnessSwitchedLook = Extract<NativeChatNoticeLook, { kind: 'harness-switched' }>

function HarnessBadge({
  agent,
  executionHostId,
  label,
  strong
}: {
  agent: string
  executionHostId?: string
  label: string
  strong?: boolean
}): React.JSX.Element {
  const iconAgent = launchSettingsAgent(agent)
  return (
    <span
      className={
        strong
          ? 'inline-flex min-w-0 items-center gap-1 font-medium whitespace-nowrap text-chat-foreground'
          : 'inline-flex min-w-0 items-center gap-1 whitespace-nowrap'
      }
    >
      <AgentVariantIcon
        agent={iconAgent}
        executionHostId={executionHostId}
        size={12}
        className="shrink-0"
      />
      <span className="truncate">{label}</span>
    </span>
  )
}

function changedWords(t: Translate, via: AgentSessionChangeSurface | undefined, when: string) {
  if (via === 'cli') {
    return t(
      'components.native-chat.notices.changedFromCli',
      'Changed from the command line · {{when}}',
      { when }
    )
  }
  if (via === 'composer') {
    return t('components.native-chat.notices.changedInChat', 'Changed in this chat · {{when}}', {
      when
    })
  }
  return t('components.native-chat.notices.changedAt', 'Changed · {{when}}', { when })
}

/** A quiet inline divider showing where the chat switched agent or model. */
export function NativeChatHarnessSwitchedRow({
  look,
  executionHostId
}: {
  look: HarnessSwitchedLook
  executionHostId?: string
}): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const agentsVersion = useHostStructuredAgentsVersion()
  // A bot's chat other than its Home Chat: the switch left the bot's default alone.
  const botScope = useContext(BotChatSwitchScopeContext)
  const origin = look.changedBy
  const today = useNowSnapshot(30_000, getNativeChatMessageDay, origin !== undefined)
  // Cross-agent dividers written before changes carried an origin keep naming agents only.
  const endpoint = (agent: string, model?: string, modelLabel?: string): string =>
    (origin || look.sameAgent) && (model || modelLabel)
      ? harnessSwitchModelLabel(agent, model, modelLabel)
      : recomputeOn([agentsVersion], () => structuredAgentLabel(agent, executionHostId))
  const fromLabel = endpoint(look.fromAgent, look.fromModel, look.fromModelLabel)
  const toLabel = endpoint(look.toAgent, look.toModel, look.toModelLabel)
  const label = t(
    'components.native-chat.notices.harnessSwitched',
    'Switched from {{from}} to {{to}}',
    { from: fromLabel, to: toLabel }
  )
  // A bot-wide change made outside this chat did not stay in this chat.
  const thisChatOnly =
    botScope && (!origin || origin.via === 'composer')
      ? t('bots.chatAgentSwitch.thisChatOnly', 'This chat only')
      : null
  const viaCli =
    origin?.via === 'cli' ? t('components.native-chat.harnessSwitch.viaCli', 'via CLI') : null
  const at = origin ? new Date(origin.at) : null
  const formatter = getNativeChatMessageTimeFormatter(intlLocale, today)
  const time = at && !Number.isNaN(at.getTime()) ? at : null
  const changed = time
    ? changedWords(t, origin?.via, formatter.formatDated(time, today.date))
    : null
  const sideChatNote =
    thisChatOnly && botScope
      ? t(
          'bots.chatAgentSwitch.defaultStays',
          '{{name}}’s default stays {{agent}}. Switch in Home Chat to change it.',
          {
            name: botScope.botName,
            agent: recomputeOn([agentsVersion], () =>
              structuredAgentLabel(botScope.defaultAgent, executionHostId)
            )
          }
        )
      : null
  const tooltip = [changed, sideChatNote].filter(Boolean)
  const badges = (
    <span
      data-native-chat-harness-switched="true"
      // Focusable when it has a tooltip, so keyboard users can read it too.
      tabIndex={tooltip.length > 0 ? 0 : undefined}
      className="inline-flex min-w-0 items-center gap-1.5 rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <HarnessBadge agent={look.fromAgent} executionHostId={executionHostId} label={fromLabel} />
      <ArrowRight aria-hidden="true" className="size-3 shrink-0 opacity-60" />
      <HarnessBadge agent={look.toAgent} executionHostId={executionHostId} label={toLabel} strong />
      {thisChatOnly ? <span className="shrink-0 whitespace-nowrap">· {thisChatOnly}</span> : null}
      {viaCli ? <span className="shrink-0 whitespace-nowrap">· {viaCli}</span> : null}
      {time ? (
        // Hidden on narrow panes; the tooltip and label still carry it.
        <time
          dateTime={time.toISOString()}
          className="shrink-0 whitespace-nowrap tabular-nums @max-[400px]/harness-switch:hidden"
        >
          · {formatter.format(time, today.date)}
        </time>
      ) : null}
    </span>
  )
  return (
    <div className="@container/harness-switch">
      <NativeChatDividerRow
        label={[label, thisChatOnly, changed ?? viaCli].filter(Boolean).join(' · ')}
      >
        {tooltip.length > 0 ? (
          <Tooltip>
            <TooltipTrigger asChild>{badges}</TooltipTrigger>
            <TooltipContent
              side="top"
              collisionPadding={8}
              wrap="normal"
              className="max-w-[min(320px,calc(100vw-16px))] break-words"
            >
              {tooltip.map((line) => (
                <div key={line}>{line}</div>
              ))}
            </TooltipContent>
          </Tooltip>
        ) : (
          badges
        )}
      </NativeChatDividerRow>
    </div>
  )
}
