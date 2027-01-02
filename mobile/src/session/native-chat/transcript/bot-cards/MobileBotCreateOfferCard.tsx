// The card a bot shows with `orca bot create --offer`: a new bot it proposes. Nothing is made until
// the owner presses Create bot (or creates from Edit); a line then says so, from the bots there are.
import { useEffect, useMemo, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { recomputeOn } from '../../../../hooks/recompute-on'
import { Text, View } from 'react-native'
import { Bot } from 'lucide-react-native'
import { isBotMascotId } from '../../../../../../src/shared/bot-avatar'
import { botInitial } from '../../../../../../src/shared/bots/avatars/bot-avatar-fallback'
import {
  type BotOfferAgentCheck,
  botCreateOfferAgent,
  botCreateOfferOrigin,
  botCreateOfferTakenOver,
  botCreateOfferView,
  botProposalDetails
} from '../../../../../../src/shared/bots/create/bot-create-offer-view'
import { botTemplateText } from '../../../../../../src/shared/bots/create/bot-template-text'
import {
  botCreateOfferState,
  proposalCreateParams,
  type BotCreateOfferRecord
} from '../../../../../../src/shared/bots/create/bot-proposal'
import { BOTS_TEMPLATES_RUNTIME_CAPABILITY } from '../../../../../../src/shared/bot-runtime-capabilities'
import { botCreate } from '../../../../bots/core/bot-sheet-operations'
import {
  publishHostBot,
  useHostBotById,
  useHostBotsEntry
} from '../../../../bots/core/host-bot-store'
import { workspaceLineageRead, type PhoneBot } from '../../../../bots/core/host-bots-operations'
import { MobileBotAvatar } from '../../../../bots/avatars/MobileBotAvatar'
import { mobileBotAvatarSource } from '../../../../bots/host-bot-row-facts'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { spacing } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import type { RpcClient } from '../../../../transport/rpc/rpc-client-contract'
import { useRouteCapability } from '../../../../worktree/execution-hosts/use-route-capability'
import { chatRowType } from '../messages/mobile-native-chat-message-styles'
import { mobileNativeChatSessionOptionSay } from '../../input/session-options/native-chat-session-option-copy'
import { mobileBotCreateOfferSay } from './mobile-bot-card-copy'
import { useMobileBotCardHost } from './mobile-bot-card-host'
import { useMobileBotOfferAnswer } from './use-mobile-bot-offer-answer'
import { MobileBotCardFallback } from './MobileBotCardFallback'
import { CHAT_CARD_ICON } from '../kit/mobile-native-chat-card-layout'
import { MobileNativeChatCard, mobileNativeChatSavedForLater } from '../kit/MobileNativeChatCard'
import {
  MobileNativeChatDetailsSheet,
  MobileNativeChatSheetButton,
  useMobileNativeChatDetailsSheet
} from '../kit/MobileNativeChatDetailsSheet'
import { NOTIFICATION_MARK } from '../kit/MobileNativeChatNotificationRow'
import { MobileNativeChatSettledLine } from '../kit/MobileNativeChatSettledLine'
import { useNewBotAgentChoices } from '../../../../bots/create/MobileNewBotPickers'
import {
  forgetOfferAgentChoices,
  readOfferAgentChoices,
  type NewBotAgentChoices
} from '../../../../bots/create/new-bot-host-reads'
import type { Translate } from '../../../../i18n/mobile-i18n'
import type { BotAgent } from '../../../../../../src/shared/bot-types'
import { useBotAgentLabels } from '../../../../bots/core/mobile-bot-sheet-copy'
import { useMobileBotOfferDestinationHostScope } from './mobile-bot-offer-destination-host'
import { MobileBotOfferRunMetadata, MobileRemoteBotOfferCard } from './MobileBotOfferRunMetadata'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../../src/shared/execution-host/execution-host'
import { errorMessage } from '../../../../../../src/shared/errors/error-message'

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
    <MobileRemoteBotOfferCard
      proposal={props.offer.proposal}
      destination={destination}
      fontScale={props.fontScale}
    />
  ) : (
    <MobileSameHostBotOfferCard {...props} />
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
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const queryClient = useQueryClient()
  const say = mobileBotCreateOfferSay(t)
  const host = useMobileBotCardHost()
  const client = host?.client ?? null
  const proposer = useHostBotById(offer.botId)
  const teammate = proposer?.shareViewer !== undefined
  const bots = useHostBotsEntry(host?.hostKey ?? null)?.bots ?? NO_BOTS
  const takesTemplates = useRouteCapability(BOTS_TEMPLATES_RUNTIME_CAPABILITY)
  const sheet = useMobileNativeChatDetailsSheet()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const answer = useMobileBotOfferAnswer(offer.botId, cardId)
  const state = proposer ? botCreateOfferState(offer, proposer, teammate ? [] : bots) : null
  const created =
    !teammate && state?.kind === 'created' ? bots.find((bot) => bot.id === state.botId) : undefined
  const taken = useTakenOver(client, created?.folderWorkspaceId, offer.proposal.worktrees)
  // Only an open card that asks for an agent asks the computer whether it can run it.
  const asked = offer.proposal.agent
  // Tapping a card asks again (its agent installed, removed or turned off, a computer back since).
  // `ready` is the answer it could run on: a read that can't tell takes nothing back.
  const [{ askedAgain, ready }, setRecheck] = useState<{
    askedAgain: number
    ready: { client: RpcClient; choices: NewBotAgentChoices } | null
  }>({ askedAgain: 0, ready: null })
  const read = useMemo(
    () =>
      recomputeOn([askedAgain], () => async (from: RpcClient) => {
        const readyHere = ready?.client === from ? ready.choices : null
        const choices = await readOfferAgentChoices(from, readyHere !== null)
        const couldNotTell =
          choices.failed || (asked && choices.unavailable?.[asked] === 'check-failed')
        return couldNotTell && readyHere ? readyHere : choices
      }),
    [asked, askedAgain, ready]
  )
  const choices = useNewBotAgentChoices(
    !teammate && asked && (state?.kind === 'open' || state?.kind === 'nameTaken') ? client : null,
    read
  )
  const destinationHostId = useMobileBotOfferDestinationHostScope(
    asked ? offer.proposal.destination : undefined
  )
  const agentLabel = useBotAgentLabels(destinationHostId)
  if (!proposer || !state || !host) {
    return (
      <MobileBotCardFallback
        icon={Bot}
        title={t('chat.botCards.offer.fallbackTitle', 'New bot offer')}
        meta={t('chat.botCards.finishOnComputer', 'Finish it in Orca on your computer')}
        fallback={fallback}
        fontScale={fontScale}
      />
    )
  }
  const { proposal } = offer
  const view = botCreateOfferView(offer, state, created, taken, say, (text) =>
    botTemplateText(text, t)
  )
  const fromOffer = { botId: proposer.id, offerId: offer.offerId }
  // The agent the card asks for, never swapped for another, else its proposer's. A proposer's agent
  // this build doesn't know isn't made directly; Edit picks one.
  const runs =
    view.open || (view.createdBotId && asked)
      ? botCreateOfferAgent(
          proposal,
          proposer,
          view.open && !teammate
            ? offerAgentCheck(asked, choices, t, host.hostLabel)
            : { kind: 'ready' },
          agentLabel,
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
      templatePackages: takesTemplates
    })
  const fail = (caught: unknown) => setError(errorMessage(caught))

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
      .then((response) =>
        publishHostBot(host.hostKey, botCreate.interpret(response).bot, queryClient)
      )
      .catch(fail)
      .finally(() => setBusy(false))
  }

  const remote = host.executionHost && host.executionHost !== LOCAL_EXECUTION_HOST_ID
  const shownError = error ?? answer.error
  const warning =
    runs?.warning ??
    (!teammate && view.open && view.open.actions !== 'rename' && !runs
      ? t(
          'chat.botCards.offer.unknownAgent',
          '{{bot}} runs an agent this app doesn’t know. Edit to pick one.',
          { bot: proposer.name }
        )
      : null)
  const testID = `bot-create-offer-card:${cardId}`
  const face = (size: number) => (
    <MobileBotAvatar
      avatar={
        proposal.mascot && isBotMascotId(proposal.mascot)
          ? { kind: 'mascot', id: proposal.mascot }
          : { kind: 'text', text: botInitial(proposal.name) }
      }
      size={size}
    />
  )
  const more = () => {
    sheet.show()
    if (client && choices && runs) {
      if (choices.unavailable?.[runs.agent] === 'check-failed') {
        forgetOfferAgentChoices(client, choices)
      }
      setRecheck({
        askedAgain: askedAgain + 1,
        ready: runs.create === 'ready' ? { client, choices } : null
      })
    }
  }
  const settled = created ? (
    <MobileNativeChatSettledLine
      icon={<MobileBotAvatar avatar={mobileBotAvatarSource(created)} size={NOTIFICATION_MARK} />}
      label={t('chat.botCards.offer.createdCapsule', 'Created {{name}}', { name: view.title })}
      detail={view.takeover}
      onPress={() => host.openBotHome(created)}
      // A chat can hold several created cards; each says which bot it opens.
      accessibilityLabel={[say('openBot', { name: view.title }), view.takeover]
        .filter(Boolean)
        .join(', ')}
      fontScale={fontScale}
      testID={testID}
    />
  ) : !view.open ? (
    <MobileNativeChatSettledLine
      declined
      label={view.title}
      detail={view.line.text}
      fontScale={fontScale}
      testID={testID}
    />
  ) : null
  const rename = view.open?.actions === 'rename'
  return (
    <>
      <MobileNativeChatCard
        icon={face(CHAT_CARD_ICON)}
        title={view.title}
        text={rename ? view.open?.note : view.line.text}
        problem={
          shownError
            ? { tone: 'red', text: shownError, keepText: true }
            : warning
              ? { tone: 'amber', text: warning, keepText: true }
              : null
        }
        later={{
          label: mobileNativeChatSavedForLater(t, view.title),
          icon: face(NOTIFICATION_MARK),
          disabled: busy,
          // A teammate can't make it, so Not now is their one answer.
          ...(teammate ? { closed: answer.dismissed, onClose: answer.dismiss } : {})
        }}
        onOpen={more}
        onOpenHint={t('common.details', 'Details')}
        actions={
          teammate
            ? []
            : rename
              ? [{ label: say('rename'), onPress: edit }]
              : [
                  agent || !warning
                    ? { label: say('create'), pending: busy, disabled: !agent, onPress: create }
                    : { label: say('edit'), onPress: edit }
                ]
        }
        settled={settled}
        fontScale={fontScale}
        testID={testID}
      />
      <MobileNativeChatDetailsSheet
        sheet={sheet}
        title={view.title}
        subtitle={rename ? view.line.text : (view.open?.note ?? undefined)}
      >
        <View style={styles.details}>
          {botProposalDetails(proposal, (text) => botTemplateText(text, t)).map((detail) => (
            <View key={detail.label} style={styles.detail}>
              <Text style={[styles.detailLabel, chatRowType(1)]}>{say(detail.label)}</Text>
              <Text style={[styles.detailText, chatRowType(1)]}>{detail.text}</Text>
            </View>
          ))}
        </View>
        <MobileBotOfferRunMetadata
          host={offer.proposal.destination?.label ?? (remote ? host.hostLabel : undefined)}
          agentHostId={destinationHostId}
          runs={runs}
          fontScale={1}
        />
        {teammate ? null : (
          <MobileNativeChatSheetButton label={say('edit')} onPress={() => sheet.close(edit)} />
        )}
      </MobileNativeChatDetailsSheet>
    </>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  details: { gap: spacing.md, paddingBottom: spacing.sm },
  detail: { gap: spacing.xxs },
  // The label leads: it is what you look for.
  detailLabel: { color: colors.textPrimary, fontWeight: '500' },
  detailText: { color: colors.textSecondary }
}))
