import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { randomUUID } from 'node:crypto'
import { PrioritySemaphore } from '../../../shared/concurrency/priority-semaphore'
import type { CliBatchHost, CliBatchAnswer } from '../../../shared/updater/agent-cli-update-mode'
import { AGENT_CLI_UPDATE_RUNTIME_CAPABILITY } from '../../../shared/agent-launch/installation/agent-cli-update'
import {
  AGENT_CLI_UPDATE_CHECK_TIMEOUT_MS,
  AGENT_CLI_UPDATE_RUN_TIMEOUT_MS
} from '../../../shared/agent-launch/installation/agent-cli-update-runs'
import { AGENT_CLI_AUTO_UPDATE_CAPABILITY } from '../../runtime/host-runtime-capabilities'
import { getRuntimeEnvironmentRegistryRoot } from '../runtime-environments/catalog/runtime-environment-registry-root'
import { getRuntimeEnvironmentStatusSnapshot } from '../runtime-environments/connections/runtime-environment-request-connections'
import { getRuntimeEnvironmentTransportGeneration } from '../runtime-environments/connections/runtime-environment-transport-generation'
import { callPairedRuntimeEnvironment } from '../runtime-environments/requests/runtime-environment-transport-routing'

const agent = 'claude' as const
const planSchema = lazyZodSchema(() =>
  z.object({ agent: z.literal('claude'), targetVersion: z.string().max(64) })
)
const receiptSchema = lazyZodSchema(() =>
  z.object({
    requestId: z.string(),
    outcome: z.enum(['succeeded', 'failed', 'deferred', 'manual', 'pending', 'interrupted'])
  })
)
const models = lazyZodSchema(() =>
  z.array(z.object({ id: z.string(), name: z.string(), minVersion: z.string() }))
)
const update = lazyZodSchema(() =>
  z.object({
    agent: z.literal('claude'),
    installedVersion: z.string(),
    latestVersion: z.string(),
    command: z.string(),
    runnable: z.boolean(),
    models: models.optional()
  })
)
const offersSchema = lazyZodSchema(() =>
  z.object({
    updates: z.array(update).max(1),
    current: z.array(z.literal(agent)).max(1).optional(),
    channelLags: z
      .array(
        z.object({
          agent: z.literal(agent),
          installedVersion: z.string(),
          channelLatestVersion: z.string(),
          models,
          switchCommand: z.string().optional()
        })
      )
      .max(1)
      .optional()
  })
)

export async function remoteCliBatch(
  hosts: CliBatchHost[],
  allowed: () => boolean,
  checked?: (runtimeId: string) => void
) {
  const checks = new PrioritySemaphore(4)
  const installs = new PrioritySemaphore(2)
  const seen = new Set<string>()
  const unique = hosts.filter(({ runtimeId }) => !seen.has(runtimeId) && seen.add(runtimeId))
  return Promise.all(unique.map(run))
  async function run(host: CliBatchHost): Promise<CliBatchAnswer> {
    const { environmentId: id, runtimeId, pairingRevision } = host
    const row: CliBatchAnswer = { ...host, outcome: 'skipped' }
    const generation = getRuntimeEnvironmentTransportGeneration(id)
    const supports = (capability: string) =>
      getRuntimeEnvironmentStatusSnapshot(id)?.status?.capabilities?.includes(capability)
    const call = async (method: string, params: object) => {
      const capability =
        method === 'check' ? AGENT_CLI_UPDATE_RUNTIME_CAPABILITY : AGENT_CLI_AUTO_UPDATE_CAPABILITY
      let dispatched = false
      const onDispatched = () => {
        dispatched = true
        if (method === 'autoPlan' || method === 'check') {
          checked?.(runtimeId)
        }
      }
      const liveOnly = () =>
        (dispatched || allowed()) &&
        generation === getRuntimeEnvironmentTransportGeneration(id) &&
        !!supports(capability)
      if (!liveOnly()) {
        throw new Error('CLI batch withdrawn')
      }
      const response = await callPairedRuntimeEnvironment(
        getRuntimeEnvironmentRegistryRoot(),
        id,
        `agentCliUpdate.${method}`,
        params,
        method === 'autoRun' ? AGENT_CLI_UPDATE_RUN_TIMEOUT_MS : AGENT_CLI_UPDATE_CHECK_TIMEOUT_MS,
        pairingRevision,
        undefined,
        { liveOnly, onDispatched, background: true, expectedEnvironmentRuntimeId: runtimeId }
      )
      if (!response.ok || !liveOnly()) {
        throw new Error('CLI batch unavailable')
      }
      return response.result
    }
    const release = await checks.acquire(0)
    try {
      if (!supports(AGENT_CLI_AUTO_UPDATE_CAPABILITY)) {
        row.offers = offersSchema.parse(await call('check', { agents: [agent] }))
        row.outcome = 'reminder'
        return row
      }
      const plan = planSchema.nullable().parse(await call('autoPlan', { agent }))
      if (!plan) {
        return { ...row, outcome: 'deferred' }
      }
      row.targetVersion = plan.targetVersion
    } catch {
      return row
    } finally {
      release()
    }
    const done = await installs.acquire(0)
    try {
      const requestId = randomUUID()
      row.requestId = requestId
      row.outcome = 'pending'
      const request = { agent, requestId, targetVersion: row.targetVersion }
      const receipt = await call('autoRun', request).catch(() => call('autoResult', { requestId }))
      const result = receiptSchema.parse(receipt)
      if (result.requestId === requestId) {
        const { outcome } = result
        row.outcome =
          outcome === 'manual' ? 'reminder' : outcome === 'interrupted' ? 'pending' : outcome
      }
      if (row.outcome === 'succeeded') {
        row.offers = { updates: [], current: [agent] }
      }
    } catch {
      return row
    } finally {
      done()
    }
    return row
  }
}
