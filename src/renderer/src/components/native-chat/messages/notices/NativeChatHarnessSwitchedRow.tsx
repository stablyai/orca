import { ArrowRight } from 'lucide-react'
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
  const fromLabel = structuredAgentLabel(look.fromAgent)
  const toLabel = structuredAgentLabel(look.toAgent)
  const label = t(
    'components.native-chat.notices.harnessSwitched',
    'Switched from {{from}} to {{to}}',
    { from: fromLabel, to: toLabel }
  )
  return (
    <NativeChatDividerRow label={label}>
      <span data-native-chat-harness-switched="true" className="inline-flex items-center gap-1.5">
        <HarnessBadge agent={look.fromAgent} />
        <ArrowRight aria-hidden="true" className="size-3 shrink-0 opacity-60" />
        <HarnessBadge agent={look.toAgent} strong />
      </span>
    </NativeChatDividerRow>
  )
}
