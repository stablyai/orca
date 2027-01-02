import type { ZodType } from 'zod'
import { CHAT_MOVE_RUNTIME_CAPABILITY } from '#shared/agent-session/capabilities/agent-session-runtime-capabilities'
import { classifyRuntimeEnvironmentHost } from '#shared/remote-runtime/host-catalog/runtime-environment-host-kind'
import {
  getPreferredPairedRuntimeConnection,
  type KnownRuntimeEnvironment
} from '#shared/remote-runtime/host-catalog/runtime-environments'
import { resolveEnvironment } from '#shared/remote-runtime/host-store/runtime-environment-store'
import {
  ChatMoveCheckReply,
  type ChatMoveCheckParams
} from '#shared/rpc-contract/chat-move/chat-move-check'
import { isRefusedByHost } from '#shared/older-versions/hosts-before'
import { getRuntimeEnvironmentRegistryRoot } from '../../environments/catalog/runtime-environment-registry-root'
import { onRuntimeEnvironmentTransportGenerationRetired } from '../../environments/connections/runtime-environment-transport-generation'
import { ensureRemoteRuntimeSharedControlConnection } from '../../environments/connections/runtime-environment-request-connections'
import { getRuntimeEnvironmentStatus } from '../../environments/status/runtime-environment-status-probe'
import { subscribeRuntimeEnvironment } from '../../environments/requests/runtime-environment-subscription-routing'

const offline = { reason: 'offline' } as const
const missing = { reason: 'needs-update' } as const

type OwnerOffer = { botId: string; offerId: string; installationId: string }
/** By shared bot's computer, the offer of its owner through which a move reads the bot there. Its status names no
 *  computer to a teammate: the offer does, and every step there checks it. */
const offers = new Map<string, OwnerOffer>()

export async function withOwnerOffer<T>(id: string, offer: OwnerOffer, run: () => Promise<T>) {
  offers.set(id, offer)
  try {
    return await run()
  } finally {
    offers.delete(id)
  }
}

/** One scope from before the first question to the last answer: a lost or changed connection ends it. */
export async function withRemoteHost<T>(
  id: string,
  local: string,
  signal: AbortSignal,
  run: (installationId: string, signal: AbortSignal) => Promise<T>
) {
  const env = await resolveEnvironment(getRuntimeEnvironmentRegistryRoot(), id).catch(() => null)
  if (!env) {
    return offline
  }
  if (env.id !== id || classifyRuntimeEnvironmentHost(env).kind !== 'network') {
    return { reason: 'unsupported' } as const
  }
  // Opening the first connection would itself count as a change.
  ensureRemoteRuntimeSharedControlConnection(id, getPreferredPairedRuntimeConnection(env))
  const lost = new AbortController()
  const stop = onRuntimeEnvironmentTransportGenerationRetired((retired) => {
    if (retired === id) {
      lost.abort()
    }
  })
  try {
    const active = AbortSignal.any([signal, lost.signal])
    const remote = await remoteInstallation(env, local, active)
    const result = typeof remote === 'string' ? await run(remote, active) : remote
    return lost.signal.aborted ? offline : result
  } catch (error) {
    if (lost.signal.aborted) {
      return offline
    }
    throw error
  } finally {
    stop()
  }
}

async function remoteInstallation(
  env: KnownRuntimeEnvironment,
  local: string,
  signal: AbortSignal
) {
  try {
    const status = await getRuntimeEnvironmentStatus(
      getRuntimeEnvironmentRegistryRoot(),
      env.id,
      undefined,
      {
        signal,
        force: true,
        expectedEnvironmentPairingRevision: env.pairingRevision ?? env.createdAt
      },
      false
    )
    if (!status.ok) {
      return isRefusedByHost(status.error) ? missing : offline
    }
    const installationId =
      status.result.hostDescriptor?.installationId ?? offers.get(env.id)?.installationId
    if (
      !status.result.capabilities?.some((c) => c === CHAT_MOVE_RUNTIME_CAPABILITY) ||
      !installationId
    ) {
      return missing
    }
    if (installationId === local) {
      return { reason: 'wrong-host' } as const
    }
    return installationId
  } catch (error) {
    return isRefusedByHost(error) ? missing : offline
  }
}

export async function readCheck(
  id: string,
  params: Extract<ChatMoveCheckParams, { installationId: string }>,
  signal: AbortSignal
): Promise<ChatMoveCheckReply> {
  const answer = await readMove(id, 'chatMove.check', params, ChatMoveCheckReply, signal)
  return 'reason' in answer || answer.installationId === params.installationId
    ? answer
    : { reason: 'wrong-host' }
}

export async function readMove<T>(
  id: string,
  method: string,
  params: unknown,
  schema: ZodType<T>,
  signal: AbortSignal,
  keepOpen?: (close: () => void) => void
): Promise<T | Extract<ChatMoveCheckReply, { reason: string }>> {
  const offer = offers.get(id)
  const [asked, sent] = offer
    ? ['botMove.offered', { botId: offer.botId, offerId: offer.offerId, call: { method, params } }]
    : [method, params]
  const result = Promise.withResolvers<T | Extract<ChatMoveCheckReply, { reason: string }>>()
  const close = () => result.resolve(offline)
  signal.addEventListener('abort', close, { once: true })
  try {
    const stream = await subscribeRuntimeEnvironment(
      getRuntimeEnvironmentRegistryRoot(),
      id,
      asked,
      sent,
      undefined,
      {
        onClose: close,
        onEvent(event) {
          if (event.type === 'error') {
            return result.resolve(isRefusedByHost(event) ? missing : offline)
          }
          if (event.type !== 'response') {
            return close()
          }
          const reply = event.response
          if (!reply.ok) {
            return result.resolve(isRefusedByHost(reply.error) ? missing : { reason: 'invalid' })
          }
          const frame = reply.result
          if (frame === 'checking') {
            return
          }
          const parsed = schema.safeParse(frame)
          if (!parsed.success) {
            return result.resolve({ reason: 'invalid' })
          }
          result.resolve(parsed.data)
        }
      },
      () => !signal.aborted,
      signal
    )
    const answer = await result.promise
    if (keepOpen) {
      keepOpen(() => stream.close())
    } else {
      stream.close()
    }
    return answer
  } catch (error) {
    return isRefusedByHost(error) ? missing : offline
  } finally {
    signal.removeEventListener('abort', close)
  }
}
