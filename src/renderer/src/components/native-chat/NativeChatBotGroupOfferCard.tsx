// The card a bot shows with `orca bot group create --offer`: a group chat it proposes. Nothing is
// created until the owner presses Create group; the card then reads Created, from the groups there are.
import { useEffect, useState } from 'react'
import { ArrowUpRight } from 'lucide-react'
import { toast } from 'sonner'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { Button } from '@/components/ui/button'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { useBots, useCardBot } from '@/lib/bot-catalog'
import { openBotGroup } from '@/lib/bot-group-catalog'
import { publishCreatedBotGroup } from '@/lib/bot-group-catalog-snapshot'
import {
  readKnownBotGroupOfferGeneration,
  refreshBotHostGroups,
  resolveBotGroupOfferGeneration,
  useBotGroups
} from '@/lib/bot-group-list'
import { createBotGroup } from '@/lib/bot-group-rpc'
import { claimCreatedBotGroupInCurrentWindow } from '@/lib/workspace/ownership/claim-created-in-window'
import { isSecondarySidebarWindow } from '@/lib/workspace/ownership/window-ownership-client'
import {
  EXECUTION_HOST_LABEL_FIELDS,
  selectExecutionHostDisplayLabel
} from '@/runtime/hosts/display/execution-host-display-label'
import { useSharedBotHostOf } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { useAppStoreFieldsWhen } from '@/store/use-app-store-keys'
import type { Bot } from '#shared/bot-types'
import type { BotGroup } from '#shared/bots/groups/bot-group'
import {
  BOT_GROUP_OFFER_COPY,
  botGroupOfferCreated,
  botGroupOfferView,
  type BotGroupOffer,
  type BotGroupOfferSay
} from '#shared/bots/groups/bot-group-offer'
import type { SharedBotHostView } from '#shared/bots/shared-with-me/shared-bot-hosts'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import type { BotCardCopyValues } from '#shared/native-chat/bot-cards/bot-card-copy'
import { botErrorMessage } from '../bots/core/bot-presentation'
import { BotGroupFaceCluster } from '../bots/groups/BotGroupFaceCluster'
import { NativeChatBotOfferHost } from './NativeChatBotOfferHost'
import {
  NativeChatCardActions,
  NativeChatCardFrame,
  NativeChatCardStatus
} from './NativeChatCardFrame'
import { NativeChatOfferActions, useNativeChatOffer } from './NativeChatOfferActions'
import { useNativeChatViewGuard } from './pane/ownership/native-chat-view-memory'

const COPY = BOT_GROUP_OFFER_COPY

const PIECES: Record<keyof typeof COPY, (t: Translate, values?: BotCardCopyValues) => string> = {
  heading: (t) => t('components.native-chat.botGroupOffer.heading', COPY.heading),
  created: (t) => t('components.native-chat.botGroupOffer.created', COPY.created),
  create: (t) => t('components.native-chat.botGroupOffer.create', COPY.create),
  open: (t) => t('components.native-chat.botGroupOffer.open', COPY.open),
  openGroup: (t, values) =>
    t('components.native-chat.botGroupOffer.openGroup', COPY.openGroup, values),
  members: (t, values) => t('components.native-chat.botGroupOffer.members', COPY.members, values),
  memberGone: (t, values) =>
    t('components.native-chat.botGroupOffer.memberGone', COPY.memberGone, values),
  membersGone: (t, values) =>
    t('components.native-chat.botGroupOffer.membersGone', COPY.membersGone, values),
  desktopOnly: (t) => t('components.native-chat.botGroupOffer.desktopOnly', COPY.desktopOnly),
  generationLookupFailed: (t) =>
    t('components.native-chat.botGroupOffer.generationLookupFailed', COPY.generationLookupFailed),
  retry: (t) => t('components.native-chat.botGroupOffer.retry', COPY.retry)
}

function OfferCard({
  offer,
  proposer,
  bots,
  messageId,
  teammate,
  sharedHost
}: {
  offer: BotGroupOffer
  proposer: Bot
  bots: readonly Bot[]
  messageId: string
  teammate: boolean
  sharedHost: SharedBotHostView | null
}): React.JSX.Element {
  const t = useTranslate()
  const say: BotGroupOfferSay = (id, values) => PIECES[id](t, values)
  const answering = useNativeChatOffer(proposer.id, messageId)
  // Kept with the chat tab: a card released mid-create returns still creating.
  const [creating, setCreating, isCreating] = useNativeChatViewGuard(
    `bot-group-create:${messageId}`,
    false
  )
  const groups = useBotGroups(!teammate)
  const desktopOnly =
    !teammate && (isPairedWebClientWindow() || proposer.hostId !== LOCAL_EXECUTION_HOST_ID)
  const showProposerHost = proposer.hostId !== LOCAL_EXECUTION_HOST_ID && !isPairedWebClientWindow()
  const host = useAppStoreFieldsWhen(
    showProposerHost,
    EXECUTION_HOST_LABEL_FIELDS,
    (app) => selectExecutionHostDisplayLabel(app, proposer.hostId, { t, sharedHost }),
    null
  )
  const hostBots = bots.filter((bot) => bot.hostId === proposer.hostId)
  const created = teammate
    ? null
    : botGroupOfferCreated(
        offer,
        groups.filter((group) => group.hostId === proposer.hostId)
      )
  const knownGeneration = readKnownBotGroupOfferGeneration(proposer.hostId, offer.offerId)
  const needsGenerationLookup =
    !teammate && !desktopOnly && !created && knownGeneration === undefined
  const [lookupAttempt, setLookupAttempt] = useState(0)
  const [lookupFailed, setLookupFailed] = useState(false)
  useEffect(() => {
    if (!needsGenerationLookup) {
      setLookupFailed(false)
      return
    }
    let active = true
    setLookupFailed(false)
    void resolveBotGroupOfferGeneration(proposer.hostId, offer.offerId)
      .then((resolved) => {
        if (
          active &&
          resolved === null &&
          readKnownBotGroupOfferGeneration(proposer.hostId, offer.offerId) === undefined
        ) {
          setLookupFailed(true)
        }
      })
      .catch(() => {
        if (active) {
          setLookupFailed(true)
        }
      })
    return () => {
      active = false
    }
  }, [needsGenerationLookup, proposer.hostId, offer.offerId, lookupAttempt])
  const view = botGroupOfferView(offer, created, teammate ? [] : hostBots, say)
  const members = offer.members.flatMap(
    (member) => hostBots.find((bot) => bot.id === member.botId) ?? []
  )
  const open = (group: BotGroup): void => {
    void openBotGroup(group).catch((error: unknown) => toast.error(botErrorMessage(error)))
  }

  const create = (): void => {
    if (isCreating() || view.blocked !== null || desktopOnly || knownGeneration === undefined) {
      return
    }
    setCreating(true)
    // The host makes one group per card, however many windows press; generation stops stale presses after delete.
    void createBotGroup(proposer, {
      name: offer.name,
      botIds: offer.members.map((member) => member.botId),
      fromOffer: { botId: proposer.id, offerId: offer.offerId, generation: knownGeneration }
    })
      .then(async (group) => {
        publishCreatedBotGroup(group)
        if (isSecondarySidebarWindow()) {
          void claimCreatedBotGroupInCurrentWindow(group).catch(() => undefined)
        }
        await refreshBotHostGroups(proposer.hostId)
      })
      .catch((error: unknown) => toast.error(botErrorMessage(error)))
      .finally(() => setCreating(false))
  }

  return (
    <div className="[&_button:focus-visible]:ring-2 [&_button:focus-visible]:ring-ring">
      <NativeChatCardFrame
        avatar={
          <div className="mt-0.5 shrink-0">
            <BotGroupFaceCluster members={members} compact />
          </div>
        }
        heading={say('heading')}
        status={
          created ? (
            <NativeChatCardStatus tone="success">{say('created')}</NativeChatCardStatus>
          ) : null
        }
        label={view.title}
        title={
          created ? (
            <button
              type="button"
              className="min-w-0 rounded-sm text-left [overflow-wrap:anywhere] hover:underline focus-visible:outline-none"
              onClick={() => open(created)}
            >
              {view.title}
            </button>
          ) : (
            view.title
          )
        }
        footer={
          teammate || desktopOnly ? (
            answering.dismissed ? undefined : (
              <NativeChatOfferActions offer={answering} />
            )
          ) : created ? (
            <NativeChatCardActions stretchOnNarrow={false}>
              <Button
                type="button"
                variant="outline"
                size="sm"
                aria-label={say('openGroup', { name: view.title })}
                onClick={() => open(created)}
              >
                <ArrowUpRight aria-hidden />
                {say('open')}
              </Button>
            </NativeChatCardActions>
          ) : (
            <NativeChatOfferActions offer={answering}>
              <Button
                type="button"
                size="sm"
                disabled={creating || view.blocked !== null || knownGeneration === undefined}
                onClick={create}
              >
                {say('create')}
              </Button>
            </NativeChatOfferActions>
          )
        }
      >
        {host ? (
          <div className="mb-1 text-xs text-muted-foreground">
            <NativeChatBotOfferHost host={host} problem={null} />
          </div>
        ) : null}
        <div className="min-w-0 text-xs text-muted-foreground [overflow-wrap:anywhere]">
          <p>{view.members}</p>
          {view.purpose ? <p>{view.purpose}</p> : null}
        </div>
        {!teammate && desktopOnly && !created ? (
          <p className="mt-1 text-xs text-muted-foreground [overflow-wrap:anywhere]">
            {say('desktopOnly')}
          </p>
        ) : null}
        {!teammate && !desktopOnly && view.blocked ? (
          <p className="mt-1 text-xs text-status-warning-text [overflow-wrap:anywhere]">
            {view.blocked}
          </p>
        ) : null}
        {needsGenerationLookup && lookupFailed ? (
          <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-status-warning-text">
            <span>{say('generationLookupFailed')}</span>
            <Button
              type="button"
              variant="outline"
              size="xs"
              onClick={() => setLookupAttempt((attempt) => attempt + 1)}
            >
              {say('retry')}
            </Button>
          </div>
        ) : null}
      </NativeChatCardFrame>
    </div>
  )
}

export function NativeChatBotGroupOfferCard({
  offer,
  messageId,
  fallback
}: {
  offer: BotGroupOffer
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
  return (
    <OfferCard
      key={`${proposer.hostId}:${offer.offerId}`}
      offer={offer}
      proposer={proposer}
      bots={bots}
      messageId={messageId}
      teammate={teammate}
      sharedHost={sharedHost}
    />
  )
}
