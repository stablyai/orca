// The card a bot shows with `orca bot create --offer`: a new bot it proposes. Nothing is created until the
// owner presses Create bot (or creates it from Edit); the card then reads Created, from the bots there are.
import { Suspense, useRef } from 'react'
import { lazyWithRetry as lazy } from '@/app-shell/startup/lazy-with-retry'
import { ArrowUpRight, ChevronRight, Pencil } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { useBots, useCardBot } from '@/lib/bot-catalog'
import { useChatMemberReason } from '@/lib/bots/use-bot-member-limit'
import { useSharedBotHostOf } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { cn } from '@/lib/class-names'
import { BotAvatar, BotAvatarTile } from '../bots/avatars/BotAvatar'
import { BOT_MASCOT_URLS } from '../bots/avatars/bot-mascots'
import { botErrorMessage } from '../bots/core/bot-presentation'
import { useBotOfferCard } from '../bots/requests/use-bot-offer-card'
import { selectExecutionHostDisplayLabel } from '@/runtime/hosts/display/execution-host-display-label'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { NativeChatBotOfferAccess } from './NativeChatBotOfferAccess'
import { BotOfferWarning, NativeChatBotOfferHost } from './NativeChatBotOfferHost'
import { isBotMascotId } from '../../../../shared/bot-avatar'
import { botInitial } from '../../../../shared/bots/avatars/bot-avatar-fallback'
import { getAgentLabel } from '@/lib/agent-catalog/agent-catalog'
import { AgentIcon } from '../agent/icons/AgentIcon'
import { StateIndicatorTooltip } from '../agent/status/StateIndicatorTooltip'
import { chatUnavailableLabel } from '../agent/launch-menu/agent-menu-row-presentation'
import { useBotOfferAgentCheck } from '../bots/requests/use-bot-offer-agent-check'

const LazyNewBotDialog = lazy(() =>
  import('../bots/create/NewBotDialog').then((module) => ({ default: module.NewBotDialog }))
)
import type { Bot } from '../../../../shared/bot-types'
import {
  botCreateOfferState,
  type BotCreateOfferRecord,
  type BotProposal
} from '../../../../shared/bots/create/bot-proposal'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import type { SharedBotHostView } from '../../../../shared/bots/shared-with-me/shared-bot-hosts'
import { useAppStore } from '@/store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  botCreateOfferAgent,
  botCreateOfferOrigin,
  botCreateOfferTakenOver,
  botCreateOfferView,
  botProposalDetails,
  type BotOfferAgentCheck
} from '../../../../shared/bots/create/bot-create-offer-view'
import { botTemplateText } from '../../../../shared/bots/create/bot-template-text'
import { botCreateOfferSay } from './bot-create-offer-copy'
import { sayNativeChatSessionOptionTranslated } from './session/options/controls/native-chat-session-option-labels-text'
import {
  NativeChatCardActions,
  NativeChatCardFrame,
  NativeChatCardStatus
} from './NativeChatCardFrame'
import { NativeChatCardFact } from './NativeChatAutomationCardDetails'
import { NativeChatOfferActions, useNativeChatOffer } from './NativeChatOfferActions'
import { NativeChatExpandable } from './messages/disclosure/NativeChatExpandable'
import { useNativeChatDisclosure } from './messages/disclosure/native-chat-disclosure-store'
import { useNativeChatViewGuard } from './pane/ownership/native-chat-view-memory'

// Every new-bot card in a chat shares this prefix, so opening one closes the rest.
const BOT_CREATE_CARD_DISCLOSURE = 'bot-create-card:'

/** How many of the asked-for workspaces are under the new bot now. */
function useTakenOver(bot: Bot | undefined, worktrees: BotProposal['worktrees']): number {
  return useAppStoreKey('workspaceLineageByChildKey', (workspaceLineageByChildKey) =>
    botCreateOfferTakenOver(
      bot,
      worktrees,
      (child) => workspaceLineageByChildKey[child]?.parentWorkspaceKey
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
  teammate: boolean
  sharedHost: SharedBotHostView | null
}

function OfferCard({
  messageId,
  teammate,
  sharedHost,
  ...props
}: OfferCardProps): React.JSX.Element {
  const t = useTranslate()
  const say = botCreateOfferSay(t)
  const { offer, proposer } = props
  const { proposal } = offer
  const answering = useNativeChatOffer(proposer.id, messageId)
  // Kept with the chat tab: a card released mid-create returns still creating.
  const guard = useNativeChatViewGuard(`bot-create:${messageId}`, false)
  const creating = guard[0]
  const [editing, setEditing, isEditing] = useNativeChatViewGuard(undefined, false)
  const card = useBotOfferCard({ ...props, teammate, editing, setEditing, creating: guard })
  const showProposerHost = proposer.hostId !== LOCAL_EXECUTION_HOST_ID && !isPairedWebClientWindow()
  const pairedHost = useAppStore((app) =>
    !card.hostLabel && showProposerHost
      ? selectExecutionHostDisplayLabel(app, proposer.hostId, { t, sharedHost })
      : null
  )
  const host = card.hostLabel ?? pairedHost
  const { state, created } = card
  const { open, setOpen } = useNativeChatDisclosure(
    messageId ? `${BOT_CREATE_CARD_DISCLOSURE}${messageId}` : undefined,
    useChatMemberReason() !== null,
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
  const shown = { ...offer, proposal: { ...proposal, worktrees: card.worktrees } }
  const taken = useTakenOver(created, card.worktrees)
  const view = botCreateOfferView(shown, state, created, taken, say, (text) =>
    botTemplateText(text, t)
  )
  const details = botProposalDetails(proposal, (text) => botTemplateText(text, t))
  const hasDetails = details.length > 0
  const agent =
    view.open || (view.createdBotId && proposal.agent)
      ? botCreateOfferAgent(
          { ...proposal, agent: card.agent },
          proposer,
          check,
          getAgentLabel,
          say,
          created,
          sayNativeChatSessionOptionTranslated
        )
      : null
  const editLabel = say('edit')
  const createDisabled =
    creating || editing || (agent !== null && agent.create !== 'ready') || card.createBlocked
  const create = (): void => {
    if (!createDisabled && !isEditing()) {
      void card.accept().catch((error: unknown) => toast.error(botErrorMessage(error)))
    }
  }

  return (
    <div
      className="group/card [&_button:focus-visible]:ring-2 [&_button:focus-visible]:ring-ring"
      // The agent may have been installed, removed or turned off since: looking at the card asks again.
      onPointerEnter={recheck}
      onFocus={recheck}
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
          !teammate && !card.checkCreation && view.open?.actions === 'editAndCreate' ? (
            <Tooltip>
              <span className="-my-1 flex opacity-0 group-hover/card:opacity-100 group-focus-within/card:opacity-100 [@media(hover:none)]:opacity-100">
                <TooltipTrigger asChild>
                  <Button
                    type="button"
                    variant="ghost-muted"
                    size="icon-xs"
                    aria-label={editLabel}
                    disabled={creating}
                    onClick={card.edit}
                  >
                    <Pencil aria-hidden />
                  </Button>
                </TooltipTrigger>
              </span>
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
              className="min-w-0 rounded-sm text-left [overflow-wrap:anywhere] hover:underline focus-visible:outline-none"
              onClick={card.openCreated}
            >
              {view.title}
            </button>
          ) : (
            view.title
          )
        }
        footer={
          teammate ? (
            view.open === null || answering.dismissed ? undefined : (
              <NativeChatOfferActions offer={answering} />
            )
          ) : view.line.kind === 'deleted' && !card.checkCreation ? undefined : (
            <NativeChatCardActions
              stretchOnNarrow={false}
              start={card.blockedHint && <BotOfferWarning message={card.blockedHint} />}
            >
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
                <Button type="button" size="sm" disabled={creating} onClick={card.edit}>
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
        {host || agent ? (
          <div className="mb-1 overflow-hidden text-xs text-muted-foreground">
            {/* Clip the separator of whichever group starts a line. */}
            <div className="-ml-3.5 flex flex-wrap items-baseline *:flex *:min-w-0 *:max-w-full">
              {host ? (
                <span>
                  <span className="w-3.5 shrink-0 text-center" aria-hidden>
                    ·
                  </span>
                  <NativeChatBotOfferHost host={host} problem={card.blockedHint} />
                </span>
              ) : null}
              {agent ? (
                <span>
                  <span className="w-3.5 shrink-0 text-center" aria-hidden>
                    ·
                  </span>
                  <StateIndicatorTooltip label={agent.label}>
                    <span
                      role="img"
                      aria-label={agent.label}
                      className="inline-flex min-w-0 items-center gap-1"
                    >
                      <span className="flex shrink-0" aria-hidden>
                        <AgentIcon agent={agent.agent} size={12} />
                      </span>
                      <span className="[overflow-wrap:anywhere]">{agent.text}</span>
                    </span>
                  </StateIndicatorTooltip>
                </span>
              ) : null}
            </div>
          </div>
        ) : null}
        {view.open ? <NativeChatBotOfferAccess proposal={proposal} /> : null}
        <div className="min-w-0 text-xs text-muted-foreground [overflow-wrap:anywhere]">
          <p className={hasDetails && !open ? 'line-clamp-2' : undefined}>{view.purpose}</p>
          {view.takeover ? <p>{view.takeover}</p> : null}
          {view.open?.note ? <p>{view.open.note}</p> : null}
        </div>
        {hasDetails ? (
          <Button
            ref={toggle}
            type="button"
            variant="link-muted"
            size="inlineText"
            className="mt-1"
            aria-expanded={open}
            aria-label={t('components.native-chat.botCreateOffer.details', 'Details of {{name}}', {
              name: view.title
            })}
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
      {!teammate && editing ? (
        <Suspense fallback={null}>
          <LazyNewBotDialog
            open
            onOpenChange={setEditing}
            proposal={proposal}
            offerAcceptance={card.dialog}
            initialSetup={agent ? { agent: agent.agent, launch: proposal.launch } : undefined}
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
  const sharedHost = useSharedBotHostOf(proposer?.hostId ?? LOCAL_EXECUTION_HOST_ID)
  if (!proposer) {
    return <p className="text-sm text-chat-foreground-faint">{fallback}</p>
  }
  const teammate = sharedHost !== null || proposer.shareViewer !== undefined
  const hostBots = bots.filter((bot) => bot.hostId === proposer.hostId)
  return (
    <OfferCard
      key={`${proposer.hostId}:${offer.offerId}`}
      offer={offer}
      proposer={proposer}
      bots={bots}
      messageId={messageId}
      legacyState={botCreateOfferState(offer, proposer, teammate ? [] : hostBots)}
      teammate={teammate}
      sharedHost={sharedHost}
    />
  )
}
