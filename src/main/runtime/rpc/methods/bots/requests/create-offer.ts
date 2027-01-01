// `orca bot create --offer`: a bot proposes a new bot, and Orca puts a card in its chat. Nothing is
// created until the owner presses Create bot on it.
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { AgentJournalPlainStatusItem } from '../../../../../../shared/agent-session/journal/agent-session-journal-types'
import { AGENT_SESSION_TURN_NOTICE_PRESENTATION } from '../../../../../../shared/agent-session/journal/agent-session-turn-notice'
import { tuiAgentDisplayName } from '../../../../../../shared/agent-launch/catalog/tui-agent-display-names'
import { piModelOptionIdRefusal } from '../../../../../../shared/agent-session/options/catalog-providers/agent-session-option-catalog-pi'
import { parseBotAvatar, randomMascotAvatar } from '../../../../../../shared/bot-avatar'
import {
  BOTS_CREATE_NO_GREETING_RUNTIME_CAPABILITY,
  BOTS_CREATE_RUNTIME_CAPABILITY
} from '../../../../../../shared/bot-runtime-capabilities'
import type { BotAgent } from '../../../../../../shared/bot-types'
import { unknownBotAgentRefusal } from '#shared/bots/core/bot-agents'
import {
  BOT_CREATE_OFFER_DESTINATION_FRAME_KIND,
  BOT_CREATE_OFFER_DESTINATION_NO_GREETING_FRAME_KIND,
  botCreateOfferBody,
  botCreateOfferRunText,
  botCreateOfferText,
  type BotCreateOfferRecord,
  type BotOfferDestination
} from '../../../../../../shared/bots/create/bot-proposal'
import { botOfferSourceKey } from '#shared/rpc-contract/bot-remote-offer-params'
import { RuntimeHostDescriptorSchema } from '../../../../../../shared/remote-runtime/host-status/runtime-host-descriptor'
import { RuntimeEnvironmentStoreError } from '../../../../../../shared/remote-runtime/host-store/runtime-environment-store-records'
import { RemoteRuntimeClientError } from '../../../../../../shared/remote-runtime/remote-runtime-client-error'
import { BotCreateOfferRequest } from '../../../../../../shared/rpc-contract/bots-params'
import { lazyZodSchema } from '../../../../../../shared/schema/lazy-zod-schema'
import { botOfSession } from '../../../../../bots/chats/bot-session-tabs'
import { LOOK_AROUND_REFUSAL } from '../../../../../bots/bot-look-around-policy'
import { refuseBotGroupRoomCard } from '../../../../../bots/groups/bot-group-session-access'
import { onRuntimeEnvironmentTransportGenerationRetired } from '../../../../environments/connections/runtime-environment-transport-generation'
import {
  isRuntimeEnvironmentManuallyDisconnected,
  runtimeEnvironmentManualDisconnectCount
} from '../../../../environments/connectivity/runtime-environment-manual-disconnect'
import { getStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  boundPayload,
  PROVIDER_FRAME_PAYLOAD_LIMITS
} from '../../../../../native-chat/agent-session-journal/item-lifecycle/journal-payload-bounds'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import type { OrchestrationWorkerServer } from '../../../../orchestration/federation/environment-transport'
import { defineMethod, InvalidArgumentError } from '../../../core'

const OfferDestinationStatus = lazyZodSchema(() =>
  z.object({
    capabilities: z.array(z.string()).optional(),
    hostDescriptor: RuntimeHostDescriptorSchema.pick({ installationId: true }).optional()
  })
)
const OfferDestinationAgents = lazyZodSchema(() =>
  z.object({
    agents: z.array(z.string()),
    unavailable: z.record(z.string(), z.string()).optional(),
    offer: z
      .object({ botsEnabled: z.boolean(), nameTaken: z.boolean(), accountReady: z.boolean() })
      .optional()
  })
)

async function resolveOfferServer(runtime: OrcaRuntimeService, selector: string) {
  try {
    return await runtime.parts.orchestration.resolveOrchestrationWorkerServer(selector)
  } catch (error) {
    if (error instanceof RuntimeEnvironmentStoreError && error.code === 'invalid_argument') {
      throw new InvalidArgumentError(error.message)
    }
    throw error
  }
}

async function checkBotOfferDestination(
  runtime: OrcaRuntimeService,
  selector: string,
  name: string,
  agent: BotAgent,
  noGreeting?: boolean
): Promise<{ destination: BotOfferDestination; nameTaken: boolean }> {
  const server = await resolveOfferServer(runtime, selector)
  const id = server.environmentId
  const disconnects = runtimeEnvironmentManualDisconnectCount(id)
  const disconnected = () =>
    isRuntimeEnvironmentManuallyDisconnected(id) ||
    runtimeEnvironmentManualDisconnectCount(id) !== disconnects
  const failure = () =>
    new RemoteRuntimeClientError(
      'runtime_manually_disconnected',
      `The saved server ${server.name} was disconnected. Connect it before proposing a bot there.`
    )
  if (disconnected()) {
    throw failure()
  }
  const controller = new AbortController()
  const release = onRuntimeEnvironmentTransportGenerationRetired((environmentId) => {
    if (environmentId === id && disconnected()) {
      controller.abort(failure())
    }
  })
  try {
    const result = await readBotOfferDestination(
      runtime,
      server,
      selector,
      name,
      agent,
      controller.signal,
      noGreeting
    )
    if (disconnected()) {
      throw failure()
    }
    return result
  } finally {
    release()
    controller.abort()
  }
}

async function readBotOfferDestination(
  runtime: OrcaRuntimeService,
  server: OrchestrationWorkerServer,
  selector: string,
  name: string,
  agent: BotAgent,
  signal: AbortSignal,
  noGreeting?: boolean
): Promise<{ destination: BotOfferDestination; nameTaken: boolean }> {
  const read = async <T>(method: string, schema: z.ZodType<T>, params?: unknown): Promise<T> => {
    const result = schema.safeParse(
      await runtime.parts.orchestration.callOrchestrationWorkerServer(
        server.environmentId,
        method,
        params,
        15_000,
        undefined,
        { expectedEnvironmentPairingRevision: server.pairingRevision, observeOnly: true, signal }
      )
    )
    if (!result.success) {
      throw new RemoteRuntimeClientError(
        'invalid_runtime_response',
        `Could not verify bot creation on ${server.name} because its ${method} response was invalid.`
      )
    }
    return result.data
  }
  const status = await read('status.get', OfferDestinationStatus)
  if (!status.capabilities?.includes(BOTS_CREATE_RUNTIME_CAPABILITY)) {
    throw new RemoteRuntimeClientError(
      'incompatible_runtime',
      `${server.name} does not support bot creation. Update Orca on that server and try again.`
    )
  }
  if (noGreeting && !status.capabilities.includes(BOTS_CREATE_NO_GREETING_RUNTIME_CAPABILITY)) {
    throw new RemoteRuntimeClientError(
      'incompatible_runtime',
      `${server.name} does not support deferring the initial greeting yet. Update Orca on that server or omit --no-greeting.`
    )
  }
  const installationId = status.hostDescriptor?.installationId
  if (!installationId) {
    throw new InvalidArgumentError(`Could not verify the identity of Orca on ${server.name}.`)
  }
  const choices = await read('bots.agentChoices', OfferDestinationAgents, { proposedName: name })
  if (!choices.offer) {
    throw new RemoteRuntimeClientError(
      'incompatible_runtime',
      `Update Orca on ${server.name} so it can check a remote bot offer.`
    )
  }
  if (!choices.offer.botsEnabled) {
    throw new InvalidArgumentError(`Bots are turned off on ${server.name}.`)
  }
  if (!choices.offer.nameTaken) {
    if (!choices.offer.accountReady) {
      throw new InvalidArgumentError(`Ask your owner to sign in to Orca on ${server.name} first.`)
    }
    if (!choices.agents.includes(agent) || choices.unavailable?.[agent]) {
      throw new InvalidArgumentError(
        `${server.name} cannot run ${tuiAgentDisplayName(agent) ?? agent}. Choose an agent available there with --agent.`
      )
    }
  }
  const current = await resolveOfferServer(runtime, selector)
  if (
    current.environmentId !== server.environmentId ||
    current.pairingRevision !== server.pairingRevision ||
    current.peerFingerprint !== server.peerFingerprint
  ) {
    throw new RemoteRuntimeClientError(
      'server_pairing_changed',
      `The pairing for ${server.name} changed while checking the offer. Check the saved server and try again.`
    )
  }
  return {
    destination: { version: 1, installationId, label: current.name },
    nameTaken: choices.offer.nameTaken
  }
}

function remoteBotOfferBody(
  offer: BotCreateOfferRecord,
  botName: string
): AgentJournalPlainStatusItem {
  const payload = boundPayload(JSON.stringify(offer), PROVIDER_FRAME_PAYLOAD_LIMITS)
  if (payload.truncated) {
    throw new InvalidArgumentError('This remote bot offer is too long to save.')
  }
  // The notice envelope keeps the chat readable and the offer inert on older builds.
  return {
    kind: 'status',
    text: botCreateOfferText(offer, botName),
    presentation: AGENT_SESSION_TURN_NOTICE_PRESENTATION,
    providerFrame: {
      provider: 'orca',
      kind: offer.proposal.noGreeting
        ? BOT_CREATE_OFFER_DESTINATION_NO_GREETING_FRAME_KIND
        : BOT_CREATE_OFFER_DESTINATION_FRAME_KIND,
      payload
    }
  }
}

export const BOT_CREATE_OFFER_METHOD = defineMethod({
  name: 'bots.createOffer',
  permission: 'workspace',
  share: 'not-shared',
  callers: { phone: 'refused', teammate: 'refused' },
  params: BotCreateOfferRequest,
  handler: async ({ callerSessionId, on, ...proposal }, { runtime, pairedDeviceId }) => {
    runtime.parts.bots.records.assertEnabled()
    // A session id names a chat only on its own host.
    const bot =
      pairedDeviceId === undefined
        ? botOfSession(runtime.parts.bots.records, callerSessionId)
        : null
    if (!bot) {
      throw new InvalidArgumentError("Run this from a bot's chat.")
    }
    if (runtime.parts.bots.lookAround.botOfLook(callerSessionId)) {
      throw new InvalidArgumentError(LOOK_AROUND_REFUSAL)
    }
    const wanted = proposal.name.toLowerCase()
    if (
      on === undefined &&
      runtime.parts.bots.records.list().some((entry) => entry.name.toLowerCase() === wanted)
    ) {
      return {
        offered: false,
        message: `Your owner already has a bot named ${proposal.name}; no card was shown. Pick another name.`
      }
    }
    refuseBotGroupRoomCard(callerSessionId)
    const host = getStructuredAgentSessionHost()
    // Null for a session this host doesn't run.
    const chat = await host?.captureAgentStartDestination(callerSessionId)
    if (!host || !chat) {
      throw new InvalidArgumentError('Run this from your chat in Orca.')
    }
    const agent = proposal.agent ?? bot.agent
    const model = proposal.launch?.model
    const { customAcpAgents } = runtime.parts.host.requireStore().getSettings()
    // A server that the offer names knows its own agents and is asked below.
    const refusal =
      (on === undefined && proposal.agent
        ? unknownBotAgentRefusal(proposal.agent, customAcpAgents)
        : undefined) ?? (agent === 'pi' && model ? piModelOptionIdRefusal(model) : undefined)
    if (refusal) {
      throw new InvalidArgumentError(refusal)
    }
    const remote =
      on === undefined
        ? null
        : await checkBotOfferDestination(runtime, on, proposal.name, agent, proposal.noGreeting)
    if (remote?.nameTaken) {
      return {
        offered: false,
        message: `${remote.destination.label} already has a bot named ${proposal.name}; no offer was shown. Pick another name.`
      }
    }
    const mascot = parseBotAvatar(randomMascotAvatar(null))
    const offeredAt = Date.now()
    const offerId = randomUUID()
    const offer = {
      botId: bot.id,
      offerId,
      proposal: {
        ...proposal,
        ...(proposal.launch ? { agent } : {}),
        ...(mascot?.kind === 'mascot' ? { mascot: mascot.id } : {})
      },
      offeredAt
    }
    const appended = await host.appendAgentStart(
      chat,
      {
        body: remote
          ? remoteBotOfferBody(
              { ...offer, proposal: { ...offer.proposal, agent, destination: remote.destination } },
              bot.name
            )
          : botCreateOfferBody(offer, bot.name),
        messageId: `bot-create-offer:${offerId}`
      },
      offeredAt
    )
    if (!remote && appended && proposal.noGreeting) {
      runtime.parts.host
        .requireStore()
        .parts.bots.saveBotOfferRow(
          'botOfferOptions',
          botOfferSourceKey({ botId: bot.id, offerId }),
          { noGreeting: true }
        )
    }
    if (remote) {
      if (!appended) {
        throw new InvalidArgumentError('Your asking chat changed before the offer could be shown.')
      }
      return {
        offered: true,
        message: `Your owner now sees an offer for ${proposal.name} on ${remote.destination.label}${proposal.launch ? ` (${botCreateOfferRunText(offer.proposal)})` : ''}. Accepting it requires remote bot creation support.`
      }
    }
    const setup = botCreateOfferRunText(offer.proposal)
    const agentLabel = setup ? ` on ${setup}` : ''
    const greetingNote = proposal.noGreeting ? ' without running an initial greeting turn' : ''
    return {
      offered: true,
      message: `Your owner now sees a card proposing ${proposal.name}${agentLabel}. Nothing is created until they press Create bot; if they create it, it starts with this purpose in its SOUL.md${proposal.worktrees?.length ? ' and takes over those workspaces' : ''}${greetingNote}.`
    }
  }
})
