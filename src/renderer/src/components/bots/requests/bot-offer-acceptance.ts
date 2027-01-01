import { callBotRpc, type BotRef } from '@/lib/bot-hosts'
import { createBot, openBotHomeTab, readHostBots, refreshBotHost } from '@/lib/bot-catalog'
import { runtimeHostConnectionStateForEntry } from '@/runtime/hosts/connections/runtime-host-connection-state'
import { useAppStore } from '@/store'
import {
  readRuntimeStatuses,
  type RuntimeStatuses
} from '@/store/slices/runtime-status/views/runtime-status-owner'
import { translate } from '@/i18n/i18n'
import {
  BOTS_CREATE_NO_GREETING_RUNTIME_CAPABILITY,
  BOTS_CREATE_RUNTIME_CAPABILITY,
  BOTS_REMOTE_OFFER_ACCEPT_RUNTIME_CAPABILITY
} from '#shared/bot-runtime-capabilities'
import type { Bot } from '#shared/bot-types'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import {
  lastVerifiedRuntimeStatus,
  isRuntimeHostContactRevoked
} from '#shared/remote-runtime/host-status/runtime-host-status'
import type { BotCreateParams } from '#shared/rpc-contract/bots-params'
import {
  BotRemoteOfferCreateParams,
  type BotOfferKey,
  type BotOfferSourceState
} from '#shared/rpc-contract/bot-remote-offer-params'
import type { RpcSendParams } from '#shared/rpc-contract/rpc-send-params'
import type { TypedReplyMethod } from '#shared/rpc-contract/rpc-typed-call'

export type BotOfferRoute = {
  hostId: ExecutionHostId
  label: string
  installationId?: string
  revision?: number
  runtimeId?: string
  supportsNoGreeting?: boolean
  blocked?: 'offline' | 'no-bots'
}

export function botOfferHostError(label: string): Error {
  return new Error(
    translate(
      'bots.new.offerUnavailable',
      'Can’t accept the offer on {{host}}. Check its name, agent and account there.',
      { host: label }
    )
  )
}

export function botOfferRoutes(
  environments: ReturnType<typeof useAppStore.getState>['runtimeEnvironments'],
  statuses: RuntimeStatuses,
  ownInstallationId: string | null,
  options?: { requireNoGreeting?: boolean }
): BotOfferRoute[] {
  return [
    {
      hostId: LOCAL_EXECUTION_HOST_ID,
      installationId: ownInstallationId ?? undefined,
      supportsNoGreeting: true,
      label: translate('auto.components.sidebar.hostSection.thisComputer', 'This computer')
    },
    ...environments.map((environment): BotOfferRoute => {
      const revision = environment.pairingRevision ?? environment.createdAt
      const entry = statuses.get(environment.id)
      const status =
        !isRuntimeHostContactRevoked(entry) &&
        (!entry?.snapshot || entry.snapshot.pairingRevision === revision)
          ? lastVerifiedRuntimeStatus(entry)
          : null
      const connection = runtimeHostConnectionStateForEntry(entry)
      const online =
        status && (connection === 'connected' || connection === 'workspace-window-closed')
      const supportsNoGreeting = Boolean(
        status?.capabilities?.includes(BOTS_CREATE_NO_GREETING_RUNTIME_CAPABILITY)
      )
      const capable =
        status?.capabilities?.includes(BOTS_CREATE_RUNTIME_CAPABILITY) &&
        status.capabilities.includes(BOTS_REMOTE_OFFER_ACCEPT_RUNTIME_CAPABILITY) &&
        (!options?.requireNoGreeting || supportsNoGreeting)
      return {
        hostId: toRuntimeExecutionHostId(environment.id),
        label: environment.name,
        revision,
        installationId: status?.hostDescriptor?.installationId,
        runtimeId: status?.runtimeId,
        supportsNoGreeting,
        blocked: !online ? 'offline' : !capable || !status.hostDescriptor ? 'no-bots' : undefined
      }
    })
  ]
}

function requireOfferRoute(route: BotOfferRoute, options?: { requireNoGreeting?: boolean }): void {
  if (route.hostId === LOCAL_EXECUTION_HOST_ID) {
    return
  }
  const current = botOfferRoutes(
    useAppStore.getState().runtimeEnvironments,
    readRuntimeStatuses(),
    null,
    options
  ).find(({ hostId }) => hostId === route.hostId)
  if (
    !current ||
    current.blocked ||
    (options?.requireNoGreeting && !current.supportsNoGreeting) ||
    current.revision !== route.revision ||
    current.runtimeId !== route.runtimeId ||
    current.installationId !== route.installationId
  ) {
    throw botOfferHostError(route.label)
  }
}

type BotOfferMethod = Extract<TypedReplyMethod, 'bots.agentChoices' | `bots.offer.${string}`>

function routeOptions(route: BotOfferRoute) {
  return {
    expectedEnvironmentPairingRevision: route.revision,
    expectedEnvironmentRuntimeId: route.runtimeId
  }
}

function offerRpc<Method extends BotOfferMethod, Shape = unknown>(
  route: BotOfferRoute,
  method: Method,
  params: RpcSendParams<Method>,
  background = false
) {
  requireOfferRoute(route)
  return callBotRpc<Method, Shape>(route, method, params, { ...routeOptions(route), background })
}

export async function readBotOfferAcceptance(source: BotOfferRoute, offer: BotOfferKey) {
  return offerRpc(source, 'bots.offer.reservation', offer, true)
}

export async function acceptBotOffer(
  source: BotOfferRoute,
  destination: BotOfferRoute,
  offer: BotOfferKey,
  params: BotCreateParams
): Promise<BotOfferSourceState | Bot | null> {
  const requireNoGreeting = params.noGreeting === true
  if (source.hostId === destination.hostId) {
    requireOfferRoute(source, { requireNoGreeting })
    return createBot(source.hostId, { ...params, fromOffer: offer }, routeOptions(source))
  }
  requireOfferRoute(destination, { requireNoGreeting })
  const destinationInstallationId = destination.installationId
  if (!destinationInstallationId) {
    throw botOfferHostError(destination.label)
  }
  const create = BotRemoteOfferCreateParams.parse(params)
  // A window is the host's owner, never the teammate who may not see the agents.
  const choices = await offerRpc<'bots.agentChoices', { agents: string[] }>(
    destination,
    'bots.agentChoices',
    { proposedName: create.name }
  )
  const { offer: ready, agents, unavailable } = choices
  const agentReady = create.agent && agents.includes(create.agent) && !unavailable?.[create.agent]
  if (!ready?.botsEnabled || !ready.accountReady || ready.nameTaken || !agentReady) {
    throw botOfferHostError(destination.label)
  }
  const state = await offerRpc(source, 'bots.offer.reserve', {
    offer,
    destinationInstallationId,
    create
  })
  if (state.result) {
    return state
  }
  const receipt = await offerRpc(destination, 'bots.offer.create', {
    reservation: state.reservation,
    create
  })
  return offerRpc(source, 'bots.offer.settle', receipt)
}

export async function recoverBotOffer(
  source: BotOfferRoute,
  destination: BotOfferRoute,
  state: BotOfferSourceState
) {
  const { reservation } = state
  const receipt =
    (await offerRpc(destination, 'bots.offer.lookup', reservation)) ??
    (state.result ? null : await offerRpc(destination, 'bots.offer.abandon', reservation))
  return receipt ? offerRpc(source, 'bots.offer.settle', receipt) : state
}

export function botOfferReceiptRef(
  destination: BotOfferRoute | undefined,
  state: BotOfferSourceState | null | undefined
): BotRef | undefined {
  return destination &&
    state?.result?.state === 'created' &&
    destination.installationId === state.reservation.destinationInstallationId
    ? { hostId: destination.hostId, id: state.result.botId }
    : undefined
}

export async function readCreatedOfferBot(route: BotOfferRoute, ref: BotRef): Promise<Bot | null> {
  await refreshBotHost(ref.hostId)
  requireOfferRoute(route)
  return readHostBots(ref.hostId).find((bot) => bot.id === ref.id) ?? null
}

export async function openRemoteOfferBot(route: BotOfferRoute, ref: BotRef): Promise<boolean> {
  const bot = await readCreatedOfferBot(route, ref)
  requireOfferRoute(route)
  return bot ? openBotHomeTab(bot, { rpc: routeOptions(route) }) : false
}
