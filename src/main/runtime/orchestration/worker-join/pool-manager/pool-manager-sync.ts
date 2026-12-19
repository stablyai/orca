import { readFile } from 'node:fs/promises'
import { parse as parseYaml } from 'yaml'
import { z } from 'zod'
import { lazyZodSchema } from '../../../../../shared/schema/lazy-zod-schema'
import { isRecord } from '../../../../../shared/agent-status/child-work/agent-status-child-work-value-guards'
import type {
  PoolChartValues,
  PoolManagerSyncParams,
  PoolManagerSyncResult
} from '../../../../../shared/orchestration/worker-join/pool-manager-contract'
import { OrchestrationError } from '../../orchestration-error'
import { isPoolManager } from './pool-manager-role'
import { inClusterEndpoint, K8sApiError, k8sCaller, type K8sCall } from './k8s-in-cluster-client'
import { createTokenedPod } from './pool-pod-token-secret'
import {
  deletePoolPod,
  deletePoolVolume,
  listPoolPods,
  listPoolVolumes,
  markPoolPod,
  type PoolManagerScope
} from './pool-manager-pods'

// The chart's own values, read loosely: an older chart may lack some of them.
const ChartValuesSchema = lazyZodSchema(() =>
  z
    .object({
      image: z.string(),
      chartVersion: z.string(),
      namespace: z.string(),
      persistence: z.boolean(),
      volumeRetire: z.enum(['reuse', 'delete']),
      agentsPerPod: z.number().int().min(0).max(16),
      storageClass: z.string().nullable(),
      storageGib: z.number(),
      managerCpu: z.number(),
      managerMemoryMib: z.number(),
      networkPolicy: z.boolean()
    })
    .partial()
)

function chartValuesOf(env: NodeJS.ProcessEnv): PoolChartValues {
  const parsed = ChartValuesSchema.safeParse(JSON.parse(env.ORCA_POOL_CHART_VALUES ?? '{}'))
  const raw = parsed.success ? parsed.data : {}
  return {
    image: raw.image ?? '',
    chartVersion: raw.chartVersion ?? '',
    namespace: env.ORCA_POOL_NAMESPACE ?? raw.namespace ?? '',
    persistence: raw.persistence === true,
    volumeRetire: raw.volumeRetire ?? 'reuse',
    agentsPerPod: raw.agentsPerPod ? raw.agentsPerPod : null,
    storageClass: raw.storageClass || null,
    storageGib: raw.storageGib ?? 10,
    managerCpu: raw.managerCpu ?? 0,
    managerMemoryMib: raw.managerMemoryMib ?? 0,
    networkPolicy: raw.networkPolicy === true
  }
}

async function scopeOf(env: NodeJS.ProcessEnv, chart: PoolChartValues): Promise<PoolManagerScope> {
  const templatePath = env.ORCA_POOL_WORKER_TEMPLATE ?? '/etc/orca-pool/worker-pod.yaml'
  const template: unknown = parseYaml(await readFile(templatePath, 'utf-8'))
  if (!isRecord(template)) {
    throw new Error(`${templatePath} holds no Pod manifest`)
  }
  return {
    namespace: chart.namespace,
    pool: env.ORCA_POOL_NAME ?? '',
    prefix: env.ORCA_POOL_POD_PREFIX ?? env.ORCA_POOL_NAME ?? 'orca-worker',
    template,
    storageClass: chart.storageClass,
    storageGib: chart.storageGib
  }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

async function ignoreMissing(step: Promise<void>): Promise<void> {
  try {
    await step
  } catch (error) {
    if (!(error instanceof K8sApiError && error.status === 404)) {
      throw error
    }
  }
}

let k8s: K8sCall | null = null

/** The manager's side of a sync: apply what the coordinator planned, then report the pods it sees. */
export async function syncPoolManager(
  params: PoolManagerSyncParams,
  deps: { env?: NodeJS.ProcessEnv; k8s?: K8sCall } = {}
): Promise<PoolManagerSyncResult> {
  const env = deps.env ?? process.env
  if (!isPoolManager(env)) {
    throw new OrchestrationError(
      'forbidden',
      'This Orca is not a pool manager. No effects were applied.',
      {
        effectsApplied: false
      }
    )
  }
  const chart = chartValuesOf(env)
  const scope = await scopeOf(env, chart)
  if (params.pool !== scope.pool) {
    throw new OrchestrationError(
      'invalid_argument',
      `This manager runs pool ${scope.pool}, not ${params.pool}. No effects were applied.`,
      {
        effectsApplied: false
      }
    )
  }
  const call = deps.k8s ?? (k8s ??= k8sCaller(() => inClusterEndpoint(env)))
  const errors: string[] = []
  const step = async (what: string, run: () => Promise<void>) => {
    try {
      await run()
    } catch (error) {
      errors.push(`${what}: ${errorText(error)}`)
    }
  }
  for (const name of params.delete) {
    await step(`delete pod ${name}`, () => ignoreMissing(deletePoolPod(call, scope, name)))
  }
  for (const name of params.deleteVolumes ?? []) {
    await step(`delete volume ${name}`, () => ignoreMissing(deletePoolVolume(call, scope, name)))
  }
  for (const mark of params.mark) {
    await step(`mark pod ${mark.name}`, () =>
      ignoreMissing(markPoolPod(call, scope, mark.name, mark.used))
    )
  }
  for (const create of params.create) {
    await step('create pod', async () => {
      await createTokenedPod(call, scope, create)
    })
  }
  const [{ pods, leavingVolumes }, volumes] = await Promise.all([
    listPoolPods(call, scope),
    chart.persistence ? listPoolVolumes(call, scope) : Promise.resolve([])
  ])
  const leaving = new Set(leavingVolumes)
  return {
    pods,
    chart,
    volumes: volumes.filter((v) => !leaving.has(v)),
    leavingVolumes: volumes.filter((v) => leaving.has(v)),
    errors
  }
}
