import { useMemo, type ReactNode } from 'react'
import { Bot as BotIcon } from 'lucide-react'
import { AgentStateDot } from '@/components/agent/status/AgentStateDot'
import { agentStateLabel } from '@/lib/agent-status/presentation/agent-state-label'
import { BotAvatar } from '@/components/bots/avatars/BotAvatar'
import { useBotHomeStatus } from '@/components/bots/home-chat/use-bot-home-status'
import { useBotHostLabel } from '@/components/bots/hosts/use-bot-host-label'
import { useTranslate } from '@/i18n/use-translate'
import { useBots, useBotsEnabled } from '@/lib/bot-catalog'
import { openBotLinkHome } from '@/app-shell/ipc-events/bot-link-open'
import { getRuntimeTargetHostId } from '@/runtime/rpc/targets/runtime-client-target'
import type { Bot } from '../../../../../../shared/bot-types'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../../shared/execution-host/execution-host'
import type { OrcaReference } from '../../../../../../shared/native-chat/references/orca-reference-links'
import { folderWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import { useNativeChatVisualOwner } from '@/lib/agent-session/tab-identity/native-chat-visual-owner'
import { shortName } from './native-chat-link-text'
import { NativeChatReferencePill } from './NativeChatReferencePill'
import { OrcaReferenceCard, OrcaReferenceLink } from './OrcaReferenceLink'

/** The bot a link names: the linking chat's computer's, else the only one with that id; null when
 *  several other computers list it, as the link then opens none of them. */
export function useReferencedBot(botId: string): Bot | null {
  const owner = useNativeChatVisualOwner()
  const bots = useBots(useBotsEnabled())
  const hostId = owner && getRuntimeTargetHostId(owner.target)
  return useMemo(() => {
    const named = bots.filter((bot) => bot.id === botId)
    return named.find((bot) => bot.hostId === hostId) ?? (named.length === 1 ? named[0]! : null)
  }, [bots, botId, hostId])
}

// The newest pill click; an older one whose lookup answers after it opens nothing.
let latestClick = 0

/** A thread's chat on this computer opens as a link from outside opens it, with its worker and item,
 *  when the pill's bot is this computer's; any other link opens the pill's bot. */
async function openBotReference(
  reference: Extract<OrcaReference, { kind: 'bot' }>,
  bot: Bot | null
): Promise<void> {
  const click = ++latestClick
  const isLocalBot = !bot || bot.hostId === LOCAL_EXECUTION_HOST_ID
  const outcome =
    reference.conversation && isLocalBot
      ? await window.api.ui.resolveBotLink(reference.url).catch(() => null)
      : null
  if (click !== latestClick) {
    return
  }
  if (outcome?.kind === 'chat') {
    const { openBotLink } = await import('@/app-shell/ipc-events/bot-deep-link-open')
    openBotLink(outcome)
    return
  }
  await openBotLinkHome(reference.botId, reference.conversation ?? null, bot ?? undefined)
}

export function NativeChatBotPill({
  reference,
  text,
  children
}: {
  reference: Extract<OrcaReference, { kind: 'bot' }>
  text: string
  children: ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const bot = useReferencedBot(reference.botId)
  const open = (): void => void openBotReference(reference, bot)
  const shown = { open, text, children }
  if (bot) {
    return <ListedBotPill bot={bot} {...shown} />
  }
  return (
    <BotPillView
      {...shown}
      icon={<BotIcon className="size-full text-muted-foreground" />}
      name={t('components.native-chat.reference.bot', 'Bot')}
      detail={t(
        'components.native-chat.reference.botNotListed',
        'This bot is not on any connected computer.'
      )}
      state={null}
      stateLabel={null}
    />
  )
}

type ShownProps = { open: () => void; text: string; children: ReactNode }

function ListedBotPill({ bot, ...shown }: ShownProps & { bot: Bot }): React.JSX.Element {
  const t = useTranslate()
  const status = useBotHomeStatus(bot, folderWorkspaceKey(bot.folderWorkspaceId))
  // An agent's glyphs, whose shapes differ, not the sidebar's dots, which tell done from idle by color.
  const state = status === 'active' || status === 'inactive' ? 'idle' : status
  const hostLabel = useBotHostLabel(bot.hostId)
  return (
    <BotPillView
      {...shown}
      icon={
        <BotAvatar bot={bot} className="inline-flex size-full rounded-[0.2em] border-0 text-3xs" />
      }
      name={bot.name}
      detail={hostLabel}
      state={<AgentStateDot state={state} title={null} />}
      stateLabel={bot.paused ? t('bots.row.paused', 'Paused') : agentStateLabel(state, t)}
    />
  )
}

function BotPillView({
  open,
  text,
  children,
  icon,
  name,
  detail,
  state,
  stateLabel
}: ShownProps & {
  icon: ReactNode
  name: string
  detail: string | null
  state: ReactNode
  stateLabel: string | null
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <OrcaReferenceLink
      onOpen={open}
      card={
        <OrcaReferenceCard
          icon={icon}
          title={name}
          subtitle={t('components.native-chat.reference.bot', 'Bot')}
          state={state}
          stateLabel={stateLabel}
          detail={detail}
        />
      }
    >
      <NativeChatReferencePill
        icon={icon}
        state={state}
        stateLabel={stateLabel}
        {...(text.trim().startsWith('orca://') ? { label: shortName(name), source: text } : {})}
      >
        {children}
      </NativeChatReferencePill>
    </OrcaReferenceLink>
  )
}
