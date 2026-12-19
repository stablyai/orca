// The card a bot shows with `orca bot create --offer`: a new bot it proposes. Nothing is made until
// the owner presses Create bot (or creates from Edit); the card then reads Created, from the bots there are.
import { useMemo, useState } from 'react'
import { recomputeOn } from '../../../../hooks/recompute-on'
import { Text, View } from 'react-native'
import { Check, ChevronDown, ChevronUp } from 'lucide-react-native'
import { isBotMascotId } from '../../../../../../src/shared/bot-avatar'
import { botInitial } from '../../../../../../src/shared/bots/bot-avatar-fallback'
import {
  botCreateOfferAgent,
  botCreateOfferOrigin,
  botCreateOfferView,
  botProposalDetails
} from '../../../../../../src/shared/bots/bot-create-offer-view'
import { botTemplateText } from '../../../../../../src/shared/bots/bot-template-text'
import {
  botCreateOfferState,
  proposalCreateParams,
  type BotCreateOfferRecord
} from '../../../../../../src/shared/bots/bot-proposal'
import {
  BOTS_REMOTE_OFFER_ACCEPT_RUNTIME_CAPABILITY,
  BOTS_TEMPLATES_RUNTIME_CAPABILITY
} from '../../../../../../src/shared/bot-runtime-capabilities'
import { isBotAgent } from '../../../../../../src/shared/bot-types'
import { botCreate } from '../../../../bots/bot-sheet-operations'
import { publishHostBot, useHostBotById, useHostBotsEntry } from '../../../../bots/host-bot-store'
import { mobileBotAvatarSource } from '../../../../bots/host-bot-row-facts'
import type { PhoneBot } from '../../../../bots/host-bots-operations'
import { MobileBotAvatar } from '../../../../bots/MobileBotAvatar'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { spacing, typography } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import type { RpcClient } from '../../../../transport/rpc/rpc-client-contract'
import { useRouteCapability } from '../../../../worktree/execution-hosts/use-route-capability'
import { scaledType } from '../messages/mobile-native-chat-message-styles'
import { useMobileNativeChatDisclosure } from '../viewport/mobile-native-chat-disclosure-store'
import { mobileNativeChatSessionOptionSay } from '../../input/session-options/native-chat-session-option-copy'
import { mobileBotCreateOfferSay } from './mobile-bot-card-copy'
import { useMobileBotCardHost } from './mobile-bot-card-host'
import { useMobileBotOfferAnswer } from './use-mobile-bot-offer-answer'
import { BOT_CARD_AVATAR_SIZE, MobileBotCardFrame, MobileBotCardMeta } from './MobileBotCardFrame'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { useNewBotAgentChoices } from '../../../../bots/MobileNewBotPickers'
import { forgetOfferAgentChoices, readOfferAgentChoices } from '../../../../bots/new-bot-host-reads'
import { botAgentLabel } from '../../../../bots/mobile-bot-sheet-copy'
import {
  MobileBotCreateOfferActions,
  MobileBotOfferRunMetadata,
  MobileRemoteBotOfferCard
} from './MobileBotOfferRunMetadata'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../../src/shared/execution-host/execution-host'
import {
  acceptMobileRemoteBotOffer,
  recoverMobileRemoteBotOffer
} from './mobile-bot-remote-offer-operations'
import {
  offerAgentCheck,
  useMobileBotCreateOfferRemote,
  useTakenOver
} from './use-mobile-bot-create-offer-remote'

const NO_BOTS: readonly PhoneBot[] = []

type OfferCardProps = Parameters<typeof MobileInteractiveBotOfferCard>[0]

export function MobileBotCreateOfferCard(props: OfferCardProps): React.JSX.Element {
  const proposer = useHostBotById(props.offer.botId)
  const destination = props.offer.proposal.destination
  const canAcceptRemote = useRouteCapability(BOTS_REMOTE_OFFER_ACCEPT_RUNTIME_CAPABILITY)
  return destination && proposer?.shareViewer === undefined && !canAcceptRemote ? (
    <MobileRemoteBotOfferCard
      proposal={props.offer.proposal}
      destination={destination}
      fontScale={props.fontScale}
    />
  ) : (
    <MobileInteractiveBotOfferCard {...props} />
  )
}

function MobileInteractiveBotOfferCard({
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
  const destination = !teammate ? offer.proposal.destination : undefined
  const resolvedDestination =
    destination && host?.resolveRemoteDestination
      ? host.resolveRemoteDestination(destination.installationId)
      : null
  const targetHostKey = destination
    ? (resolvedDestination?.hostKey ?? null)
    : (host?.hostKey ?? null)
  const targetClient = destination ? (resolvedDestination?.client ?? null) : client
  const targetLabel = destination
    ? (resolvedDestination?.label ?? destination.label)
    : (host?.hostLabel ?? '')
  const bots = useHostBotsEntry(targetHostKey)?.bots ?? NO_BOTS
  const takesTemplates = useRouteCapability(BOTS_TEMPLATES_RUNTIME_CAPABILITY)
  const [open, setOpen] = useMobileNativeChatDisclosure(`bot-create-card:${cardId}`, false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const answer = useMobileBotOfferAnswer(offer.botId, cardId)
  const remote = useMobileBotCreateOfferRemote({
    destination,
    client,
    hostKey: host?.hostKey ?? null,
    botId: offer.botId,
    offerId: offer.offerId
  })
  const state = !proposer
    ? null
    : destination
      ? remote.result
        ? remote.result.state === 'deleted'
          ? ({ kind: 'deleted' } as const)
          : ({ kind: 'created', botId: remote.result.botId } as const)
        : botCreateOfferState(offer, {}, bots)
      : botCreateOfferState(offer, proposer, teammate ? [] : bots)
  const created =
    !teammate && state?.kind === 'created' ? bots.find((bot) => bot.id === state.botId) : undefined
  const taken = useTakenOver(
    destination ? null : client,
    created?.folderWorkspaceId,
    destination ? undefined : offer.proposal.worktrees
  )
  // Only an open card that asks for an agent (or targets a remote computer) asks whether it can run it.
  const asked =
    offer.proposal.agent ??
    (destination && proposer && isBotAgent(proposer.agent) ? proposer.agent : undefined)
  // Tapping a card that can't run its agent asks again (an agent installed, a computer back since).
  const [askedAgain, setAskedAgain] = useState(0)
  const read = useMemo(
    () => recomputeOn([askedAgain], () => (from: RpcClient) => readOfferAgentChoices(from)),
    [askedAgain]
  )
  const choices = useNewBotAgentChoices(
    !teammate && asked && !remote.pending && (state?.kind === 'open' || state?.kind === 'nameTaken')
      ? targetClient
      : null,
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
  const blockedHint =
    destination && !targetClient
      ? t('bots.new.hostUnreachable', 'Can’t reach {{host}}', { host: targetLabel })
      : null
  // The agent the card asks for, never swapped for another, else its proposer's. A proposer's agent
  // this build doesn't know isn't made directly; Edit picks one.
  const runs =
    view.open || (view.createdBotId && asked)
      ? botCreateOfferAgent(
          proposal,
          proposer,
          view.open && !teammate && !blockedHint
            ? offerAgentCheck(asked, choices, t, targetLabel)
            : { kind: 'ready' },
          botAgentLabel,
          say,
          created,
          mobileNativeChatSessionOptionSay(t)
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
      templatePackages: takesTemplates,
      ...(destination && resolvedDestination
        ? {
            remoteDestination: {
              installationId: destination.installationId,
              destination: resolvedDestination,
              onAccepted: remote.save
            }
          }
        : {})
    })
  const fail = (caught: unknown) =>
    setError(caught instanceof Error ? caught.message : String(caught))

  const create = () => {
    if (!client || !agent) {
      return
    }
    if (destination) {
      if (!targetClient) {
        return
      }
      setBusy(true)
      setError(null)
      void acceptMobileRemoteBotOffer(
        client,
        targetClient,
        destination.installationId,
        fromOffer,
        proposalCreateParams({ ...proposal, worktrees: undefined }, agent, {
          templatePackages: takesTemplates
        })
      )
        .then(remote.save)
        .catch((caught: unknown) => {
          remote.refresh()
          fail(caught)
        })
        .finally(() => setBusy(false))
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

  const recover = () => {
    if (!client) {
      return
    }
    if (remote.pending && remote.state && targetClient) {
      setBusy(true)
      setError(null)
      void recoverMobileRemoteBotOffer(client, targetClient, remote.state)
        .then(remote.save)
        .catch(fail)
        .finally(() => setBusy(false))
      return
    }
    setError(null)
    remote.refresh()
  }

  const showCheckCreation =
    !teammate &&
    Boolean(destination) &&
    (remote.pending || (remote.failed && remote.state === undefined && !blockedHint))
  const warningText = blockedHint ?? runs?.warning ?? null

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
      meta={
        <>
          <MobileBotOfferRunMetadata
            host={
              destination
                ? targetLabel
                : host.executionHost && host.executionHost !== LOCAL_EXECUTION_HOST_ID
                  ? host.hostLabel
                  : undefined
            }
            runs={runs}
            fontScale={fontScale}
          />
          <View style={styles.metaLine}>
            {view.line.kind === 'created' ? <Check size={12} color={colors.textMuted} /> : null}
            <MobileBotCardMeta fontScale={fontScale} lines={2}>
              {view.line.text}
            </MobileBotCardMeta>
            <Chevron size={14} color={colors.textMuted} style={styles.chevron} />
          </View>
        </>
      }
      fontScale={fontScale}
      onToggle={() => {
        setOpen(!open)
        if (view.open && runs?.create === 'unavailable') {
          if (targetClient && choices?.unavailable?.[runs.agent] === 'check-failed') {
            forgetOfferAgentChoices(targetClient, choices)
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
      {view.open && warningText ? (
        <View style={styles.warning}>
          <View style={styles.warningDot} />
          <View style={styles.warningText}>
            <MobileBotCardMeta fontScale={fontScale} lines={3}>
              {warningText}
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
      <MobileBotCreateOfferActions
        teammate={teammate}
        dismissed={answer.dismissed}
        onDismiss={answer.dismiss}
        showCheckCreation={showCheckCreation}
        checkCreationDisabled={busy || Boolean(blockedHint)}
        onCheckCreation={recover}
        openActions={view.open?.actions ?? null}
        editDisabled={Boolean(destination && !targetClient)}
        onEdit={edit}
        createDisabled={busy || !agent || Boolean(destination && !targetClient)}
        onCreate={create}
        canOpen={Boolean(created)}
        openAccessibilityLabel={say('openBot', { name: view.title })}
        onOpen={() => {
          if (!created) {
            return
          }
          if (destination && resolvedDestination) {
            resolvedDestination.openBotHome(created)
          } else {
            host.openBotHome(created)
          }
        }}
        say={say}
      />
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
  warning: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm - 2 },
  warningDot: { width: 6, height: 6, borderRadius: 3, backgroundColor: colors.statusAmber },
  warningText: { flex: 1, minWidth: 0 }
}))
