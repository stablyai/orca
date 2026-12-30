import type { ZodType } from 'zod'
import { classifyRuntimeEnvironmentHost } from '#shared/remote-runtime/host-catalog/runtime-environment-host-kind'
import { resolveEnvironment } from '#shared/remote-runtime/host-store/runtime-environment-store'
import {
  ChatMoveCheckReply,
  type ChatMoveCheckParams
} from '#shared/rpc-contract/chat-move/chat-move-check'
import { isRefusedByHost } from '#shared/older-versions/hosts-before'
import { getRuntimeEnvironmentRegistryRoot } from '../../environments/catalog/runtime-environment-registry-root'
import { onRuntimeEnvironmentTransportGenerationRetired } from '../../environments/connections/runtime-environment-transport-generation'
import { getRuntimeEnvironmentStatus } from '../../environments/status/runtime-environment-status-probe'
import { subscribeRuntimeEnvironment } from '../../environments/requests/runtime-environment-subscription-routing'

const offline = { reason: 'offline' } as const
const missing = { reason: 'needs-update' } as const

export async function remoteCheck(id: string, local: string, signal: AbortSignal) {
  const root = getRuntimeEnvironmentRegistryRoot()
  try {
    const env = await resolveEnvironment(root, id)
    if (env.id !== id || classifyRuntimeEnvironmentHost(env).kind !== 'network') {
      return { reason: 'unsupported' } as const
    }
    const status = await getRuntimeEnvironmentStatus(
      root,
      id,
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
    const installationId = status.result.hostDescriptor?.installationId
    if (!status.result.capabilities?.some((c) => c === 'chat.move.v1') || !installationId) {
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
  const controller = new AbortController()
  const stop = onRuntimeEnvironmentTransportGenerationRetired((retired) => {
    if (retired === id) {
      controller.abort()
    }
  })
  const active = AbortSignal.any([signal, controller.signal])
  const result = Promise.withResolvers<T | Extract<ChatMoveCheckReply, { reason: string }>>()
  const close = () => result.resolve(offline)
  active.addEventListener('abort', close, { once: true })
  try {
    const stream = await subscribeRuntimeEnvironment(
      getRuntimeEnvironmentRegistryRoot(),
      id,
      method,
      params,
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
      () => !active.aborted,
      active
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
    active.removeEventListener('abort', close)
    stop()
  }
}
