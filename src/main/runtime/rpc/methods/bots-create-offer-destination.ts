import { z } from 'zod'
import { BOTS_CREATE_RUNTIME_CAPABILITY } from '../../../../shared/bot-runtime-capabilities'
import type { BotAgent } from '../../../../shared/bot-types'
import type { BotOfferDestination } from '../../../../shared/bots/bot-proposal'
import { tuiAgentDisplayName } from '../../../../shared/agent-launch/catalog/tui-agent-display-names'
import { RuntimeHostDescriptorSchema } from '../../../../shared/remote-runtime/host-status/runtime-host-descriptor'
import { RuntimeEnvironmentStoreError } from '../../../../shared/remote-runtime/host-store/runtime-environment-store-records'
import { RemoteRuntimeClientError } from '../../../../shared/remote-runtime/remote-runtime-client-error'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import { onRuntimeEnvironmentTransportGenerationRetired } from '../../../ipc/runtime-environments/connections/runtime-environment-transport-generation'
import {
  isRuntimeEnvironmentManuallyDisconnected,
  runtimeEnvironmentManualDisconnectCount
} from '../../../ipc/runtime-environments/connectivity/runtime-environment-manual-disconnect'
import type { OrcaRuntimeService } from '../../orca-runtime'
import type { OrchestrationWorkerServer } from '../../orchestration/federation/environment-transport'
import { InvalidArgumentError } from '../core'

const OfferDestinationStatus = lazyZodSchema(() =>
  z.object({
    capabilities: z.array(z.string()).optional(),
    hostDescriptor: RuntimeHostDescriptorSchema.pick({ installationId: true }).optional()
  })
)
const OfferDestinationBots = lazyZodSchema(() =>
  z.object({ botsEnabled: z.boolean(), bots: z.array(z.object({ name: z.string() })) })
)
const OfferDestinationAgents = lazyZodSchema(() =>
  z.object({
    agents: z.array(z.string()),
    unavailable: z.record(z.string(), z.string()).optional()
  })
)
const OfferDestinationAccount = lazyZodSchema(() => z.object({ state: z.string() }))

async function resolveOfferServer(runtime: OrcaRuntimeService, selector: string) {
  try {
    return await runtime.resolveOrchestrationWorkerServer(selector)
  } catch (error) {
    if (error instanceof RuntimeEnvironmentStoreError && error.code === 'invalid_argument') {
      throw new InvalidArgumentError(error.message)
    }
    throw error
  }
}

export async function checkBotOfferDestination(
  runtime: OrcaRuntimeService,
  selector: string,
  name: string,
  agent: BotAgent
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
      controller.signal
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
  signal: AbortSignal
): Promise<{ destination: BotOfferDestination; nameTaken: boolean }> {
  const read = async <T>(method: string, schema: z.ZodType<T>): Promise<T> => {
    const result = schema.safeParse(
      await runtime.callOrchestrationWorkerServer(
        server.environmentId,
        method,
        undefined,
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
  const installationId = status.hostDescriptor?.installationId
  if (!installationId) {
    throw new InvalidArgumentError(`Could not verify the identity of Orca on ${server.name}.`)
  }
  const [listing, choices, account] = await Promise.all([
    read('bots.list', OfferDestinationBots),
    read('bots.agentChoices', OfferDestinationAgents),
    read('orcaAccount.status', OfferDestinationAccount)
  ])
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
  if (!listing.botsEnabled) {
    throw new InvalidArgumentError(`Bots are turned off on ${server.name}.`)
  }
  const destination: BotOfferDestination = { version: 1, installationId, label: current.name }
  const wanted = name.toLowerCase()
  if (listing.bots.some((bot) => bot.name.toLowerCase() === wanted)) {
    return { destination, nameTaken: true }
  }
  if (!choices.agents.includes(agent) || choices.unavailable?.[agent]) {
    throw new InvalidArgumentError(
      `${server.name} cannot run ${tuiAgentDisplayName(agent) ?? agent}. Choose an agent available there with --agent.`
    )
  }
  if (account.state !== 'signed-in') {
    throw new InvalidArgumentError(`Ask your owner to sign in to Orca on ${server.name} first.`)
  }
  return { destination, nameTaken: false }
}
