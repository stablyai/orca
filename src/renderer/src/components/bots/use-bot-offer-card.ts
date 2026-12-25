import { useEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import { useShallow } from '@/store/shallow'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useRuntimeStatusByEnvironmentId } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { useTranslate } from '@/i18n/use-translate'
import { createBot, openBotHomeTabById, useHostBots } from '@/lib/bot-catalog'
import type { Bot } from '../../../../shared/bot-types'
import { botHostHas } from '@/lib/bot-host-status'
import { BOTS_TEMPLATES_RUNTIME_CAPABILITY } from '../../../../shared/bot-runtime-capabilities'
import {
  botCreateOfferState,
  proposalCreateParams,
  type BotCreateOfferRecord
} from '../../../../shared/bots/bot-proposal'
import {
  UNRESOLVED_OWNER_HOST_ID,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import type { BotCreateParams } from '../../../../shared/rpc-contract/bots-params'
import type { BotOfferSourceState } from '../../../../shared/rpc-contract/bot-remote-offer-params'
import {
  acceptBotOffer,
  botOfferHostError,
  botOfferReceiptRef,
  botOfferRoutes,
  readBotOfferAcceptance,
  openRemoteOfferBot,
  readCreatedOfferBot,
  recoverBotOffer,
  type BotOfferRoute
} from './bot-offer-acceptance'
import { botErrorMessage } from './bot-presentation'
import { useOwnInstallation } from './use-paired-server-client-mentions'
import { useNativeChatViewGuard } from '@/components/native-chat/pane/ownership/native-chat-view-memory'
import { useNewBotShare, type NewBotShareChoice } from './NewBotSharePicker'
import type { BotOfferDialogAcceptance } from './use-bot-offer-host-choice'

type OfferState = ReturnType<typeof botCreateOfferState>

function useBotOfferAcceptance(
  offer: BotCreateOfferRecord,
  sourceHostId: ExecutionHostId,
  read: string | true | undefined,
  editing: boolean
) {
  type Answer = { key: string; value?: BotOfferSourceState | null; failed?: true }
  const [answer, setAnswer] = useState<Answer>()
  const routing = Boolean(read || editing || answer?.value)
  const environments = useAppStoreKey('runtimeEnvironments', (runtimeEnvironments) =>
    routing ? runtimeEnvironments : null
  )
  const statuses = useRuntimeStatusByEnvironmentId()
  const installationId = useOwnInstallation()
  const routes = useMemo(
    () => (environments ? botOfferRoutes(environments, statuses, installationId) : []),
    [environments, statuses, installationId]
  )
  const selectSource = useShallow((choices: readonly BotOfferRoute[]) =>
    choices.find(({ hostId }) => hostId === sourceHostId)
  )
  const source = selectSource(routes)
  const { botId, offerId } = offer
  const key = useMemo(() => ({ botId, offerId }), [botId, offerId])
  const [revision, setRevision] = useState(0)
  const changed = useRef(0)
  const sourceKey = JSON.stringify([sourceHostId, source?.revision, botId, offerId])
  useEffect(() => {
    if (!read || !source || source.blocked) {
      return
    }
    const generation = changed.current
    let live = true
    const settle = (next: Omit<Answer, 'key'>) =>
      live && generation === changed.current && setAnswer({ key: sourceKey, ...next })
    void readBotOfferAcceptance(source, key).then(
      (value) => settle({ value }),
      () => settle({ failed: true })
    )
    return () => {
      live = false
    }
  }, [key, read, source, sourceKey, revision])
  const state = answer?.key === sourceKey ? answer.value : undefined
  const destinationId =
    state?.reservation.destinationInstallationId ?? offer.proposal.destination?.installationId
  // Two pairings claiming one installation can't say which is the destination.
  const matches = routes.filter((route) => destinationId && route.installationId === destinationId)
  return {
    key,
    routes,
    source,
    state,
    failed: answer?.key === sourceKey && answer.failed,
    destination: matches.length === 1 ? matches[0] : undefined,
    save: (value: BotOfferSourceState | null) => {
      changed.current += 1
      setAnswer({ key: sourceKey, value })
    },
    refresh: () => setRevision((previous) => previous + 1)
  }
}

/** A bot's offer card: where it is accepted, what that computer says of it, and accepting it. */
export function useBotOfferCard({
  offer,
  proposer,
  bots,
  legacyState,
  teammate = false,
  editing,
  setEditing,
  creating: [creating, setCreating, isCreating]
}: {
  offer: BotCreateOfferRecord
  proposer: Bot
  bots: readonly Bot[]
  legacyState: OfferState
  teammate?: boolean
  editing: boolean
  setEditing: (editing: boolean) => void
  creating: [boolean, (creating: boolean) => void, () => boolean]
}) {
  const t = useTranslate()
  const explicit = offer.proposal.destination
  // The owner's own choice, among the bots on the computer that would make it. Kept with the chat
  // tab under this offer's own id, as `creating` is: a card scrolled out of the transcript's window
  // comes back with its pick, and so does one remounted while its create is pending.
  const [pick, setPick] = useNativeChatViewGuard<NewBotShareChoice | null>(
    `bot-create-share:${offer.botId}:${offer.offerId}`,
    null
  )
  const share = useNewBotShare({
    hostId: proposer.hostId,
    bots: useHostBots(proposer.hostId),
    value: { hostId: proposer.hostId, choice: pick },
    onValue: (next) => setPick(next.choice),
    disabled: creating
  })
  const marker = proposer.acceptedOffers?.find(({ offerId }) => offerId === offer.offerId)?.botId
  // A deleted marker may be a remote receipt; a named computer's card always reads its receipt.
  const readReceipt = teammate
    ? undefined
    : legacyState.kind === 'deleted'
      ? marker
      : explicit && true
  const acceptance = useBotOfferAcceptance(
    offer,
    proposer.hostId,
    readReceipt,
    !teammate && editing
  )
  const { source, destination, state: remote, key: fromOffer } = acceptance
  const pending = Boolean(remote && !remote.result)
  const targetLabel =
    destination?.label ??
    (remote && remote.reservation.destinationInstallationId !== explicit?.installationId
      ? t('components.native-chat.botCreateOffer.pairedComputer', 'Paired computer')
      : explicit?.label)
  const routeBlocked = !teammate && Boolean(targetLabel && (!destination || destination.blocked))
  const sourceBlocked = !teammate && (explicit || pending) && (!source || source.blocked)
  const blockedHint =
    routeBlocked || sourceBlocked
      ? t('bots.new.hostUnreachable', 'Can’t reach {{host}}', {
          host: routeBlocked ? targetLabel : (source?.label ?? proposer.name)
        })
      : null
  const result = remote?.result
  const there = bots.filter((bot) => bot.hostId === destination?.hostId)
  const unaccepted = pending || (explicit && legacyState.kind !== 'created' && !marker)
  const state: OfferState = result
    ? result.state === 'deleted'
      ? { kind: 'deleted' }
      : { kind: 'created', botId: result.botId }
    : unaccepted
      ? botCreateOfferState(offer, {}, there)
      : legacyState
  const receiptRef = botOfferReceiptRef(destination, remote)
  const createdRef = result
    ? receiptRef
    : state.kind === 'created'
      ? { hostId: proposer.hostId, id: state.botId }
      : undefined

  const runCreate = (work: () => Promise<Bot | null>): Promise<Bot | null> => {
    if (isCreating()) {
      return Promise.resolve(null)
    }
    setCreating(true)
    return work()
      .catch((error: unknown) => {
        acceptance.refresh()
        throw error
      })
      .finally(() => setCreating(false))
  }
  const submit = (target: BotOfferRoute | undefined, params: BotCreateParams) =>
    runCreate(async () => {
      if (!explicit && (!target || target.hostId === proposer.hostId)) {
        return createBot(proposer.hostId, { ...params, fromOffer })
      }
      if (!source || !target || source.blocked || target.blocked) {
        throw botOfferHostError(target?.label ?? explicit?.label ?? proposer.name)
      }
      const accepted = await acceptBotOffer(source, target, fromOffer, params)
      if (accepted && 'id' in accepted) {
        return accepted
      }
      acceptance.save(accepted)
      const ref = botOfferReceiptRef(target, accepted)
      const bot = ref ? await readCreatedOfferBot(target, ref).catch(() => null) : null
      if (accepted && !bot) {
        setEditing(false)
      }
      return bot
    })
  const recover = async (): Promise<Bot | null> => {
    if (remote && source && destination) {
      acceptance.save(await recoverBotOffer(source, destination, remote))
    }
    return null
  }
  const openCreated = async (): Promise<void> => {
    if (remote && destination && receiptRef) {
      if (!(await openRemoteOfferBot(destination, receiptRef)) && source && !source.blocked) {
        await recover()
      }
    } else if (createdRef && !remote) {
      await openBotHomeTabById(createdRef)
    }
  }
  const agentHostId = explicit ? destination?.hostId : proposer.hostId
  const agent = offer.proposal.agent ?? (explicit ? proposer.agent : undefined)
  const createTarget = explicit ? destination : undefined
  const createAgent = offer.proposal.agent ?? proposer.agent
  const templateHost = createTarget?.hostId ?? proposer.hostId
  const options = { templatePackages: botHostHas(templateHost, BOTS_TEMPLATES_RUNTIME_CAPABILITY) }
  const toastError = (error: unknown) => toast.error(botErrorMessage(error))
  const dialog: BotOfferDialogAcceptance = {
    sourceHostId: proposer.hostId,
    explicit: Boolean(explicit),
    initial: (explicit ? destination : source) ?? {
      hostId: explicit ? UNRESOLVED_OWNER_HOST_ID : proposer.hostId,
      installationId: explicit?.installationId,
      label: explicit?.label ?? proposer.name
    },
    routes: acceptance.routes,
    busy: creating || Boolean(remote) || Boolean(explicit && remote === undefined),
    share: share.choice,
    submit
  }
  return {
    state,
    // Edit shows the choice in the dialog instead; a remote offer is made on a computer this card can't list.
    sharePicker: !teammate && !explicit && !editing && state.kind === 'open' ? share.picker : null,
    created: createdRef
      ? bots.find((bot) => bot.id === createdRef.id && bot.hostId === createdRef.hostId)
      : undefined,
    hostLabel: targetLabel,
    blockedHint,
    canOpen: !teammate && Boolean(createdRef && (!remote || !routeBlocked)),
    worktrees: remote ? undefined : offer.proposal.worktrees,
    agent,
    checkHostId: agentHostId ?? proposer.hostId,
    asked:
      !teammate && agentHostId && !pending && !blockedHint && /^(open|nameTaken)$/.test(state.kind)
        ? (agent ?? null)
        : null,
    edit: () => {
      if (!isCreating()) {
        setEditing(true)
      }
    },
    accept: () =>
      submit(createTarget, {
        ...proposalCreateParams(offer.proposal, createAgent, options),
        ...(share.shareFrom ? { shareFrom: share.shareFrom } : {})
      }),
    createBlocked:
      teammate || Boolean(explicit && (!destination || blockedHint || remote !== null)),
    checkCreation:
      !teammate &&
      (pending || (readReceipt && acceptance.failed && remote === undefined && !blockedHint))
        ? () => (pending ? void runCreate(recover).catch(toastError) : acceptance.refresh())
        : null,
    openCreated: () => void openCreated().catch(toastError),
    dialog
  }
}
