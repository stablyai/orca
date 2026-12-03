import { useEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import { useShallow } from 'zustand/react/shallow'
import { useAppStore } from '@/store'
import { useRuntimeStatusByEnvironmentId } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { useTranslate } from '@/i18n/use-translate'
import { createBot, openBotHomeTabById } from '@/lib/bot-catalog'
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
import type { BotOfferDialogAcceptance } from './use-bot-offer-host-choice'

type OfferState = ReturnType<typeof botCreateOfferState>

function onlyRoute(routes: readonly BotOfferRoute[], installationId: string) {
  const matches = routes.filter((route) => route.installationId === installationId)
  return matches.length === 1 ? matches[0] : undefined
}

/** The proposer's record of this offer's acceptance, and the computers that could accept it. */
function useBotOfferAcceptance(
  offer: BotCreateOfferRecord,
  sourceHostId: ExecutionHostId,
  active: boolean,
  read: string | true | undefined
) {
  type Answer = { key: string; value?: BotOfferSourceState | null; failed?: true }
  const [answer, setAnswer] = useState<Answer>()
  const routing = active || Boolean(answer?.value)
  const environments = useAppStore((state) => (routing ? state.runtimeEnvironments : null))
  const statuses = useRuntimeStatusByEnvironmentId(routing)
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
  return {
    key,
    routes,
    source,
    state,
    failed: answer?.key === sourceKey && answer.failed,
    // Two pairings claiming one installation can't say which is the destination.
    destination: destinationId ? onlyRoute(routes, destinationId) : undefined,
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
  editing,
  setEditing,
  creating: [creating, setCreating, isCreating]
}: {
  offer: BotCreateOfferRecord
  proposer: Bot
  bots: readonly Bot[]
  legacyState: OfferState
  editing: boolean
  setEditing: (editing: boolean) => void
  creating: [boolean, (creating: boolean) => void, () => boolean]
}) {
  const t = useTranslate()
  const explicit = offer.proposal.destination
  const marker = proposer.acceptedOffers?.find(({ offerId }) => offerId === offer.offerId)?.botId
  // A deleted marker may be a remote receipt; a named computer's card always reads its receipt.
  const readReceipt = legacyState.kind === 'deleted' ? marker : explicit && true
  const acceptance = useBotOfferAcceptance(
    offer,
    proposer.hostId,
    Boolean(readReceipt || editing),
    readReceipt
  )
  const { source, destination, state: remote, key: fromOffer } = acceptance
  const pending = Boolean(remote && !remote.result)
  const targetLabel =
    destination?.label ??
    (remote && remote.reservation.destinationInstallationId !== explicit?.installationId
      ? t('components.native-chat.botCreateOffer.pairedComputer', 'Paired computer')
      : explicit?.label)
  const routeBlocked = Boolean(targetLabel && (!destination || destination.blocked))
  const sourceBlocked = (explicit || pending) && (!source || source.blocked)
  const blockedHint =
    routeBlocked && destination?.blocked === 'no-bots'
      ? t('bots.new.hostUpdate', 'Update Orca on {{host}}', { host: targetLabel })
      : routeBlocked || sourceBlocked
        ? t('bots.new.hostUnreachable', 'Can’t reach {{host}}', {
            host: routeBlocked ? targetLabel : (source?.label ?? proposer.name)
          })
        : null
  const result = remote?.result
  const state: OfferState = result
    ? result.state === 'deleted'
      ? { kind: 'deleted' }
      : { kind: 'created', botId: result.botId }
    : pending || (explicit && legacyState.kind !== 'created' && !marker)
      ? botCreateOfferState(
          offer,
          {},
          bots.filter((bot) => bot.hostId === destination?.hostId)
        )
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
      // Never a local create in place of the computer the owner picked.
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
  const toastError = (error: unknown) => toast.error(botErrorMessage(error))
  const dialog: BotOfferDialogAcceptance = {
    sourceHostId: proposer.hostId,
    explicit: Boolean(explicit),
    initial: (explicit ? destination : source) ?? {
      hostId: explicit ? UNRESOLVED_OWNER_HOST_ID : proposer.hostId,
      label: explicit?.label ?? proposer.name
    },
    routes: acceptance.routes,
    // Until the receipt is read, Edit can't tell whether the bot already exists there.
    busy: creating || Boolean(remote) || Boolean(explicit && remote === undefined),
    submit
  }
  return {
    state,
    created: createdRef
      ? bots.find((bot) => bot.id === createdRef.id && bot.hostId === createdRef.hostId)
      : undefined,
    hostLabel:
      targetLabel && !remote && legacyState.kind === 'created'
        ? (source?.label ?? targetLabel)
        : targetLabel,
    blockedHint,
    canOpen: Boolean(createdRef && (!remote || !routeBlocked)),
    // A receipt hides the source workspaces: the bot isn't where they are.
    worktrees: remote ? undefined : offer.proposal.worktrees,
    agent,
    checkHostId: agentHostId ?? proposer.hostId,
    asked:
      agentHostId && !pending && !blockedHint && /^(open|nameTaken)$/.test(state.kind)
        ? (agent ?? null)
        : null,
    // The agent the card asks for, else the one its proposer runs on, which the owner already uses.
    accept: () =>
      submit(
        createTarget,
        proposalCreateParams(offer.proposal, offer.proposal.agent ?? proposer.agent, {
          templatePackages: botHostHas(
            createTarget?.hostId ?? proposer.hostId,
            BOTS_TEMPLATES_RUNTIME_CAPABILITY
          )
        })
      ),
    createBlocked: Boolean(explicit && (!destination || blockedHint || remote !== null)),
    // The receipt couldn't be read, or a create may have landed: check before any retry.
    checkCreation:
      pending || (explicit && acceptance.failed && remote === undefined && !blockedHint)
        ? () => (pending ? void runCreate(recover).catch(toastError) : acceptance.refresh())
        : null,
    openCreated: () => void openCreated().catch(toastError),
    dialog
  }
}
