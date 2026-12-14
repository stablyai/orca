import { useContext } from 'react'
import { ArrowRight } from 'lucide-react'
import { BotChatSwitchScopeContext } from '@/components/bots/bot-chat-switch'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { AgentVariantIcon } from '@/components/agent/icons/AgentVariantIcon'
import { useTranslate } from '@/i18n/use-translate'
import { structuredAgentLabel } from '@/lib/agent-session/launch/structured-agent-session-launch-label'
import { isTuiAgent } from '../../../../../../shared/agent-launch/catalog/tui-agent-config'
import type { NativeChatNoticeLook } from '../../../../../../shared/native-chat/transcript/notices/native-chat-notice'
import { NativeChatDividerRow } from '../../NativeChatDividerRow'

type HarnessSwitchedLook = Extract<NativeChatNoticeLook, { kind: 'harness-switched' }>

function HarnessBadge({ agent, strong }: { agent: string; strong?: boolean }): React.JSX.Element {
  const label = structuredAgentLabel(agent)
  return (
    <span
      className={
        strong
          ? 'inline-flex items-center gap-1 font-medium text-chat-foreground'
          : 'inline-flex items-center gap-1'
      }
    >
      {isTuiAgent(agent) ? <AgentVariantIcon agent={agent} size={12} /> : null}
      <span>{label}</span>
    </span>
  )
}

/** A quiet inline divider showing where the chat switched from one harness to another. */
export function NativeChatHarnessSwitchedRow({
  look
}: {
  look: HarnessSwitchedLook
}): React.JSX.Element {
  const t = useTranslate()
  // A bot's chat other than its Home Chat: the switch left the bot's default alone.
  const botScope = useContext(BotChatSwitchScopeContext)
  const fromLabel = structuredAgentLabel(look.fromAgent)
  const toLabel = structuredAgentLabel(look.toAgent)
  const label = t(
    'components.native-chat.notices.harnessSwitched',
    'Switched from {{from}} to {{to}}',
    { from: fromLabel, to: toLabel }
  )
  const thisChatOnly = botScope ? t('bots.chatAgentSwitch.thisChatOnly', 'This chat only') : null
  const badges = (
    <span
      data-native-chat-harness-switched="true"
      // Focusable when it has a tooltip, so keyboard users can read it too.
      tabIndex={botScope ? 0 : undefined}
      className="inline-flex items-center gap-1.5 rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <HarnessBadge agent={look.fromAgent} />
      <ArrowRight aria-hidden="true" className="size-3 shrink-0 opacity-60" />
      <HarnessBadge agent={look.toAgent} strong />
      {thisChatOnly ? <span>· {thisChatOnly}</span> : null}
    </span>
  )
  return (
    <NativeChatDividerRow label={thisChatOnly ? `${label} · ${thisChatOnly}` : label}>
      {botScope ? (
        <Tooltip>
          <TooltipTrigger asChild>{badges}</TooltipTrigger>
          <TooltipContent side="top">
            {t(
              'bots.chatAgentSwitch.defaultStays',
              '{{name}}’s default stays {{agent}}. Switch in Home Chat to change it.',
              { name: botScope.botName, agent: structuredAgentLabel(botScope.defaultAgent) }
            )}
          </TooltipContent>
        </Tooltip>
      ) : (
        badges
      )}
    </NativeChatDividerRow>
  )
}
