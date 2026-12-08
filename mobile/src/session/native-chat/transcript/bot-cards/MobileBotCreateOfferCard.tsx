// The card a bot shows with `orca bot create --offer`: a new bot it proposes. Nothing is made until
// the owner presses Create bot (or creates from Edit); the card then reads Created, from the bots there are.
import { useEffect, useMemo, useState } from 'react'
import { recomputeOn } from '../../../../hooks/recompute-on'
import { Text, View } from 'react-native'
import { Check, ChevronDown, ChevronUp } from '../../../../components/icons/app-icons'
import { isBotMascotId } from '../../../../../../src/shared/bot-avatar'
import { botInitial } from '../../../../../../src/shared/bots/bot-avatar-fallback'
import {
  type BotOfferAgentCheck,
  botCreateOfferAgent,
  botCreateOfferOrigin,
  botCreateOfferTakenOver,
  botCreateOfferView,
  botProposalDetails
} from '../../../../../../src/shared/bots/bot-create-offer-view'
import { botTemplateText } from '../../../../../../src/shared/bots/bot-template-text'
import {
  botCreateOfferState,
  proposalCreateParams,
  type BotCreateOfferRecord,
  type BotOfferDestination
} from '../../../../../../src/shared/bots/bot-proposal'
import {
  BOTS_REMOTE_OFFER_ACCEPT_RUNTIME_CAPABILITY,
  BOTS_TEMPLATES_RUNTIME_CAPABILITY
} from '../../../../../../src/shared/bot-runtime-capabilities'
import { botCreate } from '../../../../bots/bot-sheet-operations'
import { publishHostBot, useHostBotById, useHostBotsEntry } from '../../../../bots/host-bot-store'
import { mobileBotAvatarSource } from '../../../../bots/host-bot-row-facts'
import { workspaceLineageRead, type PhoneBot } from '../../../../bots/host-bots-operations'
import { MobileBotAvatar } from '../../../../bots/MobileBotAvatar'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { spacing, typography } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import type { RpcClient } from '../../../../transport/rpc/rpc-client-contract'
import { useRouteCapability } from '../../../../worktree/execution-hosts/use-route-capability'
import { scaledType } from '../messages/mobile-native-chat-message-styles'
import { MobileNativeChatNoticePill } from '../notices/MobileNativeChatNoticePill'
import { useMobileNativeChatDisclosure } from '../viewport/mobile-native-chat-disclosure-store'
import { mobileBotCreateOfferSay } from './mobile-bot-card-copy'
import { useMobileBotCardHost } from './mobile-bot-card-host'
import { useMobileBotOfferAnswer } from './use-mobile-bot-offer-answer'
import {
  BOT_CARD_AVATAR_SIZE,
  MobileBotCardActions,
  MobileBotCardFrame,
  MobileBotCardMeta
} from './MobileBotCardFrame'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { useNewBotAgentChoices } from '../../../../bots/MobileNewBotPickers'
import {
  forgetOfferAgentChoices,
  readOfferAgentChoices,
  type NewBotAgentChoices
} from '../../../../bots/new-bot-host-reads'
import type { Translate } from '../../../../i18n/mobile-i18n'
import type { BotAgent } from '../../../../../../src/shared/bot-types'
import { botAgentLabel } from '../../../../bots/mobile-bot-sheet-copy'
import { MobileAgentIcon } from '../../../../components/icons/MobileAgentIcon'

const NO_BOTS: readonly PhoneBot[] = []

/** Whether `host` can run the agent a card asks for, from its New bot answer; a failed read is
 *  never able, and the host's own reason is said in the phone's words. */
function offerAgentCheck(
  asked: BotAgent | undefined,
  choices: NewBotAgentChoices | null,
  t: Translate,
  computer: string
): BotOfferAgentCheck {
  if (!asked) {
    return { kind: 'ready' }
  }
  if (!choices) {
    return { kind: 'checking' }
  }
  const said = choices.unavailable?.[asked]
  if (!choices.failed && choices.agents.includes(asked) && said === undefined) {
    return { kind: 'ready' }
  }
  const reason =
    choices.failed || said === 'check-failed'
      ? t('chat.botCards.offer.checkFailed', 'Couldn’t check {{computer}}', { computer })
      : said === 'off'
        ? t('chat.botCards.offer.agentOff', 'Off in Agent settings on {{computer}}', { computer })
        : said === undefined || said === 'not-installed' || said === 'not-on-host'
          ? t('chat.botCards.offer.notOnComputer', 'Not on {{computer}}', { computer })
          : t('chat.botCards.offer.cantRunOn', 'Can’t run on {{computer}}', { computer })
  return { kind: 'unavailable', reason }
}

/** How many of the asked-for workspaces are under the new bot now; read once it exists. */
function useTakenOver(
  client: RpcClient | null,
  createdFolderId: string | undefined,
  worktrees: BotCreateOfferRecord['proposal']['worktrees']
): number {
  const [taken, setTaken] = useState(0)
  useEffect(() => {
    if (!client || !createdFolderId || !worktrees?.length) {
      return
    }
    let live = true
    void workspaceLineageRead
      .request(client)
      .then((response) => {
        const reply = workspaceLineageRead.interpret(response)
        if (live && reply.accepted) {
          const lineage = reply.value.workspaceLineage
          setTaken(
            botCreateOfferTakenOver(
              { folderWorkspaceId: createdFolderId },
              worktrees,
              (child) => lineage[child]?.parentWorkspaceKey
            )
          )
        }
      })
      // Unread, the card says it asked; it never claims a take-over it can't see.
      .catch(() => {})
    return () => {
      live = false
    }
  }, [client, createdFolderId, worktrees])
  return taken
}

type OfferCardProps = Parameters<typeof MobileSameHostBotOfferCard>[0]

export function MobileBotCreateOfferCard(props: OfferCardProps): React.JSX.Element {
  const proposer = useHostBotById(props.offer.botId)
  const destination = props.offer.proposal.destination
  return destination && proposer?.shareViewer === undefined ? (
    <MobileRemoteBotOfferCard {...props} destination={destination} />
  ) : (
    <MobileSameHostBotOfferCard {...props} />
  )
}

function MobileRemoteBotOfferCard({
  offer: { proposal },
  destination,
  fontScale
}: OfferCardProps & { destination: BotOfferDestination }): React.JSX.Element {
  const t = useMobileTranslation()
  const canAccept = useRouteCapability(BOTS_REMOTE_OFFER_ACCEPT_RUNTIME_CAPABILITY)
  const host = destination.label
  return (
    <MobileBotCardFrame
      avatar={
        <MobileBotAvatar
          avatar={{ kind: 'text', text: botInitial(proposal.name) }}
          size={BOT_CARD_AVATAR_SIZE}
        />
      }
      heading={t('chat.botCards.offer.heading', 'New bot')}
      title={proposal.name}
      meta={
        <MobileBotCardMeta fontScale={fontScale} lines={3}>
          {canAccept
            ? t(
                'chat.botCards.offer.remoteDesktop',
                'Runs on {{host}}. Open this chat on desktop to respond.',
                { host }
              )
            : t(
                'chat.botCards.offer.remoteUpdate',
                'Runs on {{host}}. Update the proposing server and open this chat on desktop.',
                { host }
              )}
        </MobileBotCardMeta>
      }
      fontScale={fontScale}
    />
  )
}

function MobileSameHostBotOfferCard({
  offer,
  cardId,
  fallback,
  fontScale
}: {
  offer: BotCreateOfferRecord
  cardId: string
  fallback: string
  fontScale: number
}): React.JSX.Element {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const say = mobileBotCreateOfferSay(t)
  const host = useMobileBotCardHost()
  const client = host?.client ?? null
  const proposer = useHostBotById(offer.botId)
  const teammate = proposer?.shareViewer !== undefined
  const bots = useHostBotsEntry(host?.hostKey ?? null)?.bots ?? NO_BOTS
  const takesTemplates = useRouteCapability(BOTS_TEMPLATES_RUNTIME_CAPABILITY)
  const [open, setOpen] = useMobileNativeChatDisclosure(`bot-create-card:${cardId}`, false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const answer = useMobileBotOfferAnswer(offer.botId, cardId)
  const state = proposer ? botCreateOfferState(offer, proposer, teammate ? [] : bots) : null
  const created =
    !teammate && state?.kind === 'created' ? bots.find((bot) => bot.id === state.botId) : undefined
  const taken = useTakenOver(client, created?.folderWorkspaceId, offer.proposal.worktrees)
  // Only an open card that asks for an agent asks the computer whether it can run it.
  const asked = offer.proposal.agent
  // Tapping a card that can't run its agent asks again (an agent installed, a computer back since).
  const [askedAgain, setAskedAgain] = useState(0)
  const read = useMemo(
    () => recomputeOn([askedAgain], () => (from: RpcClient) => readOfferAgentChoices(from)),
    [askedAgain]
  )
  const choices = useNewBotAgentChoices(
    !teammate && asked && (state?.kind === 'open' || state?.kind === 'nameTaken') ? client : null,
    read
  )
  if (!proposer || !state || !host) {
    return (
      <Text style={[styles.fallback, scaledType(typography.bodySize, fontScale)]}>{fallback}</Text>
    )
  }
  const { proposal } = offer
  const view = botCreateOfferView(offer, state, created, taken, say, (text) =>
    botTemplateText(text, t)
  )
  const fromOffer = { botId: proposer.id, offerId: offer.offerId }
  // The agent the card asks for, never swapped for another, else its proposer's. A proposer's agent
  // this build doesn't know isn't made directly; Edit picks one.
  const runs = view.open
    ? botCreateOfferAgent(
        proposal,
        proposer,
        teammate ? { kind: 'ready' } : offerAgentCheck(asked, choices, t, host.hostLabel),
        botAgentLabel,
        say
      )
    : null
  const agent = runs?.create === 'ready' ? runs.agent : null
  const edit = () =>
    host.editOffer({
      proposal,
      ...(runs ? { agent: runs.agent } : {}),
      ...(asked ? { askedBy: proposer.name } : {}),
      fromOffer,
      origin: botCreateOfferOrigin(proposal, proposer.name, say, (text) =>
        botTemplateText(text, t)
      ),
      templatePackages: takesTemplates
    })
  const fail = (caught: unknown) =>
    setError(caught instanceof Error ? caught.message : String(caught))

  const create = () => {
    if (!client || !agent) {
      return
    }
    setBusy(true)
    setError(null)
    // The host makes one bot per card, however many devices press.
    void botCreate
      .request(
        client,
        proposalCreateParams(proposal, agent, { templatePackages: takesTemplates, fromOffer })
      )
      .then((response) => publishHostBot(host.hostKey, botCreate.interpret(response).bot))
      .catch(fail)
      .finally(() => setBusy(false))
  }

  const Chevron = open ? ChevronUp : ChevronDown
  const avatar = created ? (
    <MobileBotAvatar avatar={mobileBotAvatarSource(created)} size={BOT_CARD_AVATAR_SIZE} />
  ) : (
    <MobileBotAvatar
      avatar={
        proposal.mascot && isBotMascotId(proposal.mascot)
          ? { kind: 'mascot', id: proposal.mascot }
          : { kind: 'text', text: botInitial(proposal.name) }
      }
      size={BOT_CARD_AVATAR_SIZE}
    />
  )
  return (
    <MobileBotCardFrame
      avatar={avatar}
      heading={t('chat.botCards.offer.heading', 'New bot')}
      title={view.title}
      trailing={
        runs ? (
          <View
            accessible
            accessibilityRole="image"
            accessibilityLabel={runs.label}
            style={styles.agentIcon}
          >
            <MobileAgentIcon agentId={runs.agent} size={14} />
          </View>
        ) : null
      }
      meta={
        <View style={styles.metaLine}>
          {view.line.kind === 'created' ? <Check size={12} color={colors.textMuted} /> : null}
          <MobileBotCardMeta fontScale={fontScale} lines={2}>
            {view.line.text}
          </MobileBotCardMeta>
          <Chevron size={14} color={colors.textMuted} style={styles.chevron} />
        </View>
      }
      fontScale={fontScale}
      onToggle={() => {
        setOpen(!open)
        if (runs?.create === 'unavailable') {
          if (client && choices?.unavailable?.[runs.agent] === 'check-failed') {
            forgetOfferAgentChoices(client, choices)
          }
          setAskedAgain(askedAgain + 1)
        }
      }}
      expanded={open}
      testID={`bot-create-offer-card:${cardId}`}
    >
      {open ? (
        <View style={styles.details}>
          {botProposalDetails(proposal, (text) => botTemplateText(text, t)).map((detail) => (
            <Text
              key={detail.label}
              style={[styles.detail, scaledType(typography.metaSize, fontScale)]}
            >
              <Text style={styles.detailLabel}>{`${say(detail.label)}  `}</Text>
              {detail.text}
            </Text>
          ))}
        </View>
      ) : null}
      {view.open?.note ? (
        <MobileBotCardMeta fontScale={fontScale} lines={2}>
          {view.open.note}
        </MobileBotCardMeta>
      ) : null}
      {runs?.warning ? (
        <View style={styles.warning}>
          <View style={styles.warningDot} />
          <View style={styles.warningText}>
            <MobileBotCardMeta fontScale={fontScale} lines={3}>
              {runs.warning}
            </MobileBotCardMeta>
          </View>
        </View>
      ) : null}
      {!teammate && view.open && view.open.actions !== 'rename' && !runs ? (
        <MobileBotCardMeta fontScale={fontScale} lines={2}>
          {t(
            'chat.botCards.offer.unknownAgent',
            '{{bot}} runs an agent this app doesn’t know. Edit to pick one.',
            { bot: proposer.name }
          )}
        </MobileBotCardMeta>
      ) : null}
      {(error ?? answer.error) ? (
        <Text style={[styles.error, scaledType(typography.metaSize, fontScale)]}>
          {error ?? answer.error}
        </Text>
      ) : null}
      {teammate ? (
        view.open && !answer.dismissed ? (
          <MobileBotCardActions>
            <MobileNativeChatNoticePill
              label={t('chat.botCards.offer.notNow', 'Not now')}
              onPress={answer.dismiss}
            />
          </MobileBotCardActions>
        ) : null
      ) : view.open ? (
        <MobileBotCardActions>
          {view.open.actions === 'rename' ? (
            <MobileNativeChatNoticePill label={say('rename')} onPress={edit} />
          ) : (
            <>
              <MobileNativeChatNoticePill label={say('edit')} onPress={edit} />
              <MobileNativeChatNoticePill
                label={say('create')}
                primary
                disabled={busy || !agent}
                onPress={create}
              />
            </>
          )}
        </MobileBotCardActions>
      ) : created ? (
        <MobileBotCardActions>
          <MobileNativeChatNoticePill
            label={say('open')}
            onPress={() => host.openBotHome(created)}
          />
        </MobileBotCardActions>
      ) : null}
    </MobileBotCardFrame>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  fallback: { color: colors.textMuted },
  metaLine: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  chevron: { marginLeft: 'auto' },
  details: {
    gap: spacing.xs,
    paddingTop: spacing.sm,
    borderTopWidth: 1,
    borderTopColor: colors.borderSubtle
  },
  detail: { color: colors.textPrimary },
  detailLabel: { color: colors.textMuted },
  error: { color: colors.statusRed },
  agentIcon: { marginLeft: 'auto' },
  warning: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm - 2 },
  warningDot: { width: 6, height: 6, borderRadius: 3, backgroundColor: colors.statusAmber },
  warningText: { flex: 1, minWidth: 0 }
}))
