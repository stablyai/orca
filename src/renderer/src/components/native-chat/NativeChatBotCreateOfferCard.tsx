// The card a bot shows with `orca bot create --offer`: a new bot it proposes. Nothing is created until the
// owner presses Create bot (or creates it from Edit); the card then reads Created, from the bots there are.
import { Suspense, useRef, useState } from 'react'
import { lazyWithRetry as lazy } from '@/app-shell/startup/lazy-with-retry'
import { ArrowUpRight, ChevronRight, Pencil } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { useBots, useCardBot } from '@/lib/bot-catalog'
import { cn } from '@/lib/class-names'
import { BotAvatar, BotAvatarTile } from '../bots/BotAvatar'
import { BOT_MASCOT_URLS } from '../bots/bot-mascots'
import { botErrorMessage } from '../bots/bot-presentation'
import { useBotOfferCard } from '../bots/use-bot-offer-card'
import { NativeChatBotOfferHost } from './NativeChatBotOfferHost'
import { isBotMascotId } from '../../../../shared/bot-avatar'
import { botInitial } from '../../../../shared/bots/bot-avatar-fallback'
import { getAgentLabel } from '@/lib/agent-catalog/agent-catalog'
import { AgentIcon } from '../agent/icons/AgentIcon'
import { StateIndicatorTooltip } from '../agent/status/StateIndicatorTooltip'
import { chatUnavailableLabel } from '../agent/launch-menu/agent-menu-row-presentation'
import { useBotOfferAgentCheck } from '../bots/use-bot-offer-agent-check'

const LazyNewBotDialog = lazy(() =>
  import('../bots/NewBotDialog').then((module) => ({ default: module.NewBotDialog }))
)
import type { Bot } from '../../../../shared/bot-types'
import {
  botCreateOfferState,
  type BotCreateOfferRecord,
  type BotProposal
} from '../../../../shared/bots/bot-proposal'
import { useAppStore } from '@/store'
import {
  BOT_CREATE_OFFER_COPY,
  botCreateOfferAgent,
  botCreateOfferOrigin,
  botCreateOfferTakenOver,
  botCreateOfferView,
  botProposalDetails,
  type BotCreateOfferSay,
  type BotOfferAgentCheck
} from '../../../../shared/bots/bot-create-offer-view'
import { botTemplateText } from '../../../../shared/bots/bot-template-text'
import type { BotCardCopyValues } from '../../../../shared/native-chat/bot-cards/bot-card-copy'
import {
  NativeChatCardActions,
  NativeChatCardFrame,
  NativeChatCardStatus
} from './NativeChatCardFrame'
import { NativeChatCardFact } from './NativeChatAutomationCardDetails'
import { NativeChatExpandable } from './messages/disclosure/NativeChatExpandable'
import { useNativeChatDisclosure } from './messages/disclosure/native-chat-disclosure-store'
import { useNativeChatViewGuard } from './pane/ownership/native-chat-view-memory'

// Every new-bot card in a chat shares this prefix, so opening one closes the rest.
const BOT_CREATE_CARD_DISCLOSURE = 'bot-create-card:'

const COPY = BOT_CREATE_OFFER_COPY
const PIECES: Record<keyof typeof COPY, (t: Translate, values?: BotCardCopyValues) => string> = {
  takesOverOne: (t) => t('components.native-chat.botCreateOffer.takesOverOne', COPY.takesOverOne),
  takesOverMany: (t, values) =>
    t('components.native-chat.botCreateOffer.takesOverMany', COPY.takesOverMany, values),
  created: (t) => t('components.native-chat.botCreateOffer.created', COPY.created),
  createdAskedOne: (t) =>
    t('components.native-chat.botCreateOffer.createdAskedOne', COPY.createdAskedOne),
  createdAskedMany: (t, values) =>
    t('components.native-chat.botCreateOffer.createdAskedMany', COPY.createdAskedMany, values),
  createdTookOverSome: (t, values) =>
    t(
      'components.native-chat.botCreateOffer.createdTookOverSome',
      COPY.createdTookOverSome,
      values
    ),
  createdTookOverOne: (t) =>
    t('components.native-chat.botCreateOffer.createdTookOverOne', COPY.createdTookOverOne),
  createdTookOverMany: (t, values) =>
    t(
      'components.native-chat.botCreateOffer.createdTookOverMany',
      COPY.createdTookOverMany,
      values
    ),
  askedOne: (t) => t('components.native-chat.botCreateOffer.askedOne', COPY.askedOne),
  askedMany: (t, values) =>
    t('components.native-chat.botCreateOffer.askedMany', COPY.askedMany, values),
  tookOverSome: (t, values) =>
    t('components.native-chat.botCreateOffer.tookOverSome', COPY.tookOverSome, values),
  tookOverOne: (t) => t('components.native-chat.botCreateOffer.tookOverOne', COPY.tookOverOne),
  tookOverMany: (t, values) =>
    t('components.native-chat.botCreateOffer.tookOverMany', COPY.tookOverMany, values),
  deleted: (t) => t('components.native-chat.botCreateOffer.deleted', COPY.deleted),
  nameTaken: (t, values) =>
    t('components.native-chat.botCreateOffer.nameTaken', COPY.nameTaken, values),
  rename: (t) => t('components.native-chat.botCreateOffer.rename', COPY.rename),
  edit: (t) => t('components.native-chat.botCreateOffer.edit', COPY.edit),
  create: (t) => t('components.native-chat.botCreateOffer.create', COPY.create),
  open: (t) => t('components.native-chat.botCreateOffer.open', COPY.open),
  openBot: (t, values) => t('components.native-chat.botCreateOffer.openBot', COPY.openBot, values),
  origin: (t, values) => t('components.native-chat.botCreateOffer.origin', COPY.origin, values),
  originTemplate: (t, values) =>
    t('components.native-chat.botCreateOffer.originTemplate', COPY.originTemplate, values),
  watches: (t) => t('components.native-chat.botCreateOffer.watches', COPY.watches),
  does: (t) => t('components.native-chat.botCreateOffer.does', COPY.does),
  reports: (t) => t('components.native-chat.botCreateOffer.reports', COPY.reports),
  willPropose: (t) => t('components.native-chat.botCreateOffer.willPropose', COPY.willPropose),
  takesOver: (t) => t('components.native-chat.botCreateOffer.takesOver', COPY.takesOver),
  template: (t) => t('components.native-chat.botCreateOffer.template', COPY.template),
  runsOn: (t, values) => t('components.native-chat.botCreateOffer.runsOn', COPY.runsOn, values),
  runsOnLike: (t, values) =>
    t('components.native-chat.botCreateOffer.runsOnLike', COPY.runsOnLike, values),
  asksFor: (t, values) => t('components.native-chat.botCreateOffer.asksFor', COPY.asksFor, values),
  agentUnavailable: (t, values) =>
    t('components.native-chat.botCreateOffer.agentUnavailable', COPY.agentUnavailable, values)
}
function sayWith(t: Translate): BotCreateOfferSay {
  return (id, values) => PIECES[id](t, values)
}

/** How many of the asked-for workspaces are under the new bot now. */
function useTakenOver(bot: Bot | undefined, worktrees: BotProposal['worktrees']): number {
  return useAppStore((state) =>
    botCreateOfferTakenOver(
      bot,
      worktrees,
      (child) => state.workspaceLineageByChildKey[child]?.parentWorkspaceKey
    )
  )
}

/** A proposed bot's picture: its mascot, else its initial. Also drawn on Bot templates' suggestions. */
export function ProposalAvatar({
  proposal,
  className = 'mt-0.5 size-8 rounded-lg'
}: {
  proposal: BotProposal
  className?: string
}): React.JSX.Element {
  const src =
    proposal.mascot && isBotMascotId(proposal.mascot) ? BOT_MASCOT_URLS[proposal.mascot] : null
  return <BotAvatarTile src={src} fallback={botInitial(proposal.name)} className={className} />
}

type OfferCardProps = {
  offer: BotCreateOfferRecord
  proposer: Bot
  bots: readonly Bot[]
  messageId: string
  legacyState: ReturnType<typeof botCreateOfferState>
}

function OfferCard({ messageId, ...props }: OfferCardProps): React.JSX.Element {
  const t = useTranslate()
  const say = sayWith(t)
  useTranslation()
  const { offer, proposer } = props
  const { proposal } = offer
  // Kept with the chat tab: a card released mid-create returns still creating.
  const guard = useNativeChatViewGuard(`bot-create:${messageId}`, false)
  const creating = guard[0]
  const [editing, setEditing] = useState(false)
  const card = useBotOfferCard({ ...props, editing, setEditing, creating: guard })
  const { state, created } = card
  const { open, setOpen } = useNativeChatDisclosure(
    messageId ? `${BOT_CREATE_CARD_DISCLOSURE}${messageId}` : undefined,
    false,
    BOT_CREATE_CARD_DISCLOSURE
  )
  const toggle = useRef<HTMLButtonElement>(null)
  // Only an open card that asks for an agent reads whether the accepting computer can run it.
  const { check: availability, recheck } = useBotOfferAgentCheck(card.checkHostId, card.asked)
  const check: BotOfferAgentCheck =
    availability.kind !== 'unavailable'
      ? availability
      : {
          kind: 'unavailable',
          reason:
            availability.reason === 'off'
              ? t('components.native-chat.botCreateOffer.agentOff', 'Off in Agent settings')
              : chatUnavailableLabel(availability.reason, t)
        }
  // An agent installed or a computer back since: looking at the card again asks again.
  const recheckUnavailable = (): void => {
    if (availability.kind === 'unavailable') {
      recheck()
    }
  }
  const shown = { ...offer, proposal: { ...proposal, worktrees: card.worktrees } }
  const taken = useTakenOver(created, card.worktrees)
  const view = botCreateOfferView(shown, state, created, taken, say, (text) =>
    botTemplateText(text, t)
  )
  const details = botProposalDetails(proposal, (text) => botTemplateText(text, t))
  const hasDetails = details.length > 0
  const agent =
    view.open === null || card.blockedHint
      ? null
      : botCreateOfferAgent({ agent: card.agent }, proposer, check, getAgentLabel, say)
  const agentLabel = agent ? getAgentLabel(agent.agent) : null
  const editLabel = say('edit')
  const createDisabled =
    creating || editing || (agent !== null && agent.create !== 'ready') || card.createBlocked
  const create = (): void => {
    if (!createDisabled) {
      void card.accept().catch((error: unknown) => toast.error(botErrorMessage(error)))
    }
  }

  return (
    <div
      className="group/card"
      onPointerEnter={recheckUnavailable}
      onFocus={recheckUnavailable}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && hasDetails && open) {
          event.preventDefault()
          event.stopPropagation()
          setOpen(false)
          toggle.current?.focus()
        }
      }}
    >
      <NativeChatCardFrame
        avatar={
          created ? (
            <BotAvatar bot={created} className="mt-0.5 size-8 rounded-lg" />
          ) : (
            <ProposalAvatar proposal={proposal} />
          )
        }
        heading={t('components.native-chat.botCreateOffer.heading', 'New bot')}
        trailing={
          !card.checkCreation && view.open?.actions === 'editAndCreate' ? (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="ghost-muted"
                  size="icon-xs"
                  className="-my-1 opacity-0 group-hover/card:opacity-100 group-focus-within/card:opacity-100 focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-0 group-hover/card:disabled:opacity-50 [@media(hover:none)]:opacity-100 [@media(hover:none)]:disabled:opacity-50"
                  aria-label={editLabel}
                  disabled={creating}
                  onClick={() => setEditing(true)}
                >
                  <Pencil aria-hidden />
                </Button>
              </TooltipTrigger>
              <TooltipContent side="top" sideOffset={4}>
                {editLabel}
              </TooltipContent>
            </Tooltip>
          ) : null
        }
        status={
          view.line.kind === 'purpose' ? null : (
            <NativeChatCardStatus tone={view.line.kind === 'created' ? 'success' : 'muted'}>
              {view.line.kind === 'created' ? say('created') : view.line.text}
            </NativeChatCardStatus>
          )
        }
        label={view.title}
        title={
          card.canOpen ? (
            <button
              type="button"
              className="min-w-0 rounded-sm text-left [overflow-wrap:anywhere] hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              onClick={card.openCreated}
            >
              {view.title}
            </button>
          ) : agent && agentLabel ? (
            <span className="inline-flex items-center gap-1.5">
              <span>{view.title}</span>
              <StateIndicatorTooltip label={agentLabel}>
                <span role="img" aria-label={agentLabel} className="flex shrink-0">
                  <AgentIcon agent={agent.agent} size={14} />
                </span>
              </StateIndicatorTooltip>
            </span>
          ) : (
            view.title
          )
        }
        footer={
          view.line.kind === 'deleted' && !card.checkCreation ? undefined : (
            <NativeChatCardActions stretchOnNarrow={false}>
              {card.checkCreation ? (
                <Button
                  type="button"
                  size="sm"
                  disabled={creating || Boolean(card.blockedHint)}
                  onClick={card.checkCreation}
                >
                  {t('components.native-chat.botCreateOffer.recover', 'Check creation')}
                </Button>
              ) : view.line.kind === 'created' ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  aria-label={say('openBot', { name: view.title })}
                  disabled={!card.canOpen}
                  onClick={card.openCreated}
                >
                  <ArrowUpRight aria-hidden />
                  {say('open')}
                </Button>
              ) : view.open?.actions === 'rename' ? (
                <Button
                  type="button"
                  size="sm"
                  disabled={creating}
                  onClick={() => setEditing(true)}
                >
                  {say('rename')}
                </Button>
              ) : (
                <Button type="button" size="sm" disabled={createDisabled} onClick={create}>
                  {say('create')}
                </Button>
              )}
            </NativeChatCardActions>
          )
        }
      >
        <div className="min-w-0 text-xs text-muted-foreground [overflow-wrap:anywhere]">
          <p className={hasDetails && !open ? 'line-clamp-2' : undefined}>{view.purpose}</p>
          {view.takeover ? <p>{view.takeover}</p> : null}
          {view.open?.note ? <p>{view.open.note}</p> : null}
        </div>
        {card.hostLabel ? (
          <NativeChatBotOfferHost host={card.hostLabel} problem={card.blockedHint} />
        ) : null}
        {hasDetails ? (
          <Button
            ref={toggle}
            type="button"
            variant="link-muted"
            size="inlineText"
            className="mt-1 focus-visible:ring-2 focus-visible:ring-ring"
            aria-expanded={open}
            onClick={() => setOpen(!open)}
          >
            {t('components.native-chat.notices.details', 'Details')}
            <ChevronRight
              className={cn(
                'size-3 transition-transform motion-reduce:transition-none',
                open && 'rotate-90'
              )}
              aria-hidden
            />
          </Button>
        ) : null}
        {agent?.warning ? (
          <p className="mt-1 text-xs text-status-warning-text">{agent.warning}</p>
        ) : null}
        {hasDetails ? (
          <NativeChatExpandable open={open}>
            {open ? (
              <dl className="mt-2 grid min-w-0 grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-3 gap-y-1 border-t border-border pt-2">
                {details.map((detail) => (
                  <NativeChatCardFact key={detail.label} label={say(detail.label)}>
                    {detail.text}
                  </NativeChatCardFact>
                ))}
              </dl>
            ) : null}
          </NativeChatExpandable>
        ) : null}
      </NativeChatCardFrame>
      {editing ? (
        <Suspense fallback={null}>
          <LazyNewBotDialog
            open
            onOpenChange={setEditing}
            proposal={proposal}
            offerAcceptance={card.dialog}
            initialAgent={proposal.agent}
            agentAskedBy={proposal.agent ? proposer.name : undefined}
            origin={botCreateOfferOrigin(proposal, proposer.name, say, (text) =>
              botTemplateText(text, t)
            )}
          />
        </Suspense>
      ) : null}
    </div>
  )
}

export function NativeChatBotCreateOfferCard({
  offer,
  messageId,
  fallback
}: {
  offer: BotCreateOfferRecord
  messageId: string
  /** The host's line, for a bot this window doesn't list. */
  fallback: string
}): React.JSX.Element {
  const bots = useBots()
  const { bot: proposer } = useCardBot(offer.botId)
  if (!proposer) {
    return <p className="text-sm text-chat-foreground-faint">{fallback}</p>
  }
  const hostBots = bots.filter((bot) => bot.hostId === proposer.hostId)
  return (
    <OfferCard
      key={`${proposer.hostId}:${offer.offerId}`}
      offer={offer}
      proposer={proposer}
      bots={bots}
      messageId={messageId}
      legacyState={botCreateOfferState(offer, proposer, hostBots)}
    />
  )
}
