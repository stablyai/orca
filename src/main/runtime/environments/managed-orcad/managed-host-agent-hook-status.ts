import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import type {
  ManagedHostAgentHookStatus,
  RemoteAgentHookInstallStatus
} from '#shared/agent-hook-listener/configuration/agent-hook-types'
import { getOrcadSshDeployment } from '#shared/remote-runtime/host-catalog/runtime-environments'
import { listEnvironments } from '#shared/remote-runtime/host-store/runtime-environment-store'
import { errorMessage } from '#shared/errors/error-message'
import { callRuntimeEnvironment } from '../requests/runtime-environment-transport-routing'
import { connectionManager } from '../../../ssh/application/ssh-application-context'
import { HOSTS_BEFORE, isMethodMissing } from '#shared/older-versions/hosts-before'

const MANAGED_HOST_HOOK_STATUS_TIMEOUT_MS = 5_000

// Open strings keep newer managed servers forward-compatible when they add targets, states, or skip reasons.
const RemoteAgentHookRowSchema = lazyZodSchema(() =>
  z.object({
    agent: z.string().min(1),
    state: z.string().min(1),
    configPath: z.string(),
    additionalConfigPaths: z.array(z.string()).optional(),
    managedHooksPresent: z.boolean(),
    detail: z.string().nullable(),
    skipReason: z.string().min(1).optional(),
    failureKind: z.string().min(1).optional()
  })
)

const RemoteAgentHooksStatusEnvelopeSchema = lazyZodSchema(() =>
  z.object({
    enabled: z.boolean(),
    statuses: z.array(z.unknown())
  })
)

function parseRemoteHookStatuses(rawRows: readonly unknown[]): RemoteAgentHookInstallStatus[] {
  const rows: RemoteAgentHookInstallStatus[] = []
  for (const raw of rawRows) {
    const parsed = RemoteAgentHookRowSchema.safeParse(raw)
    if (parsed.success) {
      rows.push(parsed.data)
    }
  }
  return rows
}

function describeUnavailableHost(sshTargetId: string, fallback: string): string {
  const status = connectionManager?.getState(sshTargetId)?.status
  if (status === 'reconnecting') {
    return 'SSH host is reconnecting.'
  }
  if (status === 'connecting') {
    return 'SSH host is connecting.'
  }
  if (status === 'disconnected') {
    return 'SSH host is disconnected.'
  }
  return fallback
}

export async function readManagedHostAgentHookStatuses(
  getUserDataPath: () => string
): Promise<ManagedHostAgentHookStatus[]> {
  const userDataPath = getUserDataPath()
  const environments = await listEnvironments(userDataPath)
  const managed = environments.flatMap((environment) => {
    const deployment = getOrcadSshDeployment(environment)
    return deployment ? [{ environment, sshTargetId: deployment.sshTargetId }] : []
  })
  if (managed.length === 0) {
    return []
  }
  return Promise.all(
    managed.map(async ({ environment, sshTargetId }): Promise<ManagedHostAgentHookStatus> => {
      // Bound queue wait as well as transport time so one reconnecting host cannot stall local status.
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), MANAGED_HOST_HOOK_STATUS_TIMEOUT_MS)
      timer.unref?.()
      try {
        const response = await callRuntimeEnvironment(
          userDataPath,
          environment.id,
          'agentHooks.status',
          null,
          MANAGED_HOST_HOOK_STATUS_TIMEOUT_MS,
          undefined,
          undefined,
          { observeOnly: true, background: true, signal: controller.signal }
        )
        if (!response.ok) {
          if (isMethodMissing(response.error, HOSTS_BEFORE.v1_4_313)) {
            return {
              environmentId: environment.id,
              environmentName: environment.name,
              sshTargetId,
              state: 'unsupported',
              detail:
                'Managed server predates agentHooks.status; update the remote server to inspect hooks.'
            }
          }
          return {
            environmentId: environment.id,
            environmentName: environment.name,
            sshTargetId,
            state: 'unavailable',
            detail: describeUnavailableHost(sshTargetId, response.error.message)
          }
        }
        const parsed = RemoteAgentHooksStatusEnvelopeSchema.safeParse(response.result)
        if (!parsed.success) {
          return {
            environmentId: environment.id,
            environmentName: environment.name,
            sshTargetId,
            state: 'unavailable',
            detail: 'Managed server returned an unexpected agentHooks.status payload.'
          }
        }
        return {
          environmentId: environment.id,
          environmentName: environment.name,
          sshTargetId,
          state: 'available',
          enabled: parsed.data.enabled,
          statuses: parseRemoteHookStatuses(parsed.data.statuses)
        }
      } catch (error) {
        const message = controller.signal.aborted
          ? 'Timed out querying managed SSH host for agent hook status.'
          : errorMessage(error)
        return {
          environmentId: environment.id,
          environmentName: environment.name,
          sshTargetId,
          state: 'unavailable',
          detail: describeUnavailableHost(sshTargetId, message)
        }
      } finally {
        clearTimeout(timer)
      }
    })
  )
}
