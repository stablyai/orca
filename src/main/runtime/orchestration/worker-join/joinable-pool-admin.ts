import type { OrcaRuntimeService } from '../../orca-runtime'
import type { RpcContext } from '../../rpc/core'
import { OrchestrationError } from '../orchestration-error'
import { refuseWhenWorkerFleetOff } from '../federation/worker-fleet-switch'
import { getHostPool } from '../db/hosts/host-pool-store'
import {
  createJoinablePool,
  deleteJoinablePool,
  getJoinablePool,
  listJoinablePools
} from '../db/hosts/joinable-pool-store'
import type {
  JoinablePool,
  JoinablePoolBundle,
  JoinablePoolDetails,
  JoinablePoolInput,
  JoinablePoolInstallCommand,
  JoinablePoolListResult,
  JoinablePoolValues,
  WorkerChart,
  WorkerImage
} from '#shared/orchestration/worker-join/worker-join-contract'
import { WORKER_JOIN_ERROR_CODES } from '#shared/orchestration/worker-join/worker-join-methods'
import { revokePoolLinks } from './join-link-store'
import { mintPoolLinks } from './pool-join-links'
import { resolveCoordinatorJoinEndpoint } from './coordinator-join-endpoint'
import { countActiveMembers } from './joined-worker-store'
import { retirePoolMembers } from './joined-worker-removal'
import { buildPoolBundle, resolvePoolChartDir } from './pool-chart-bundle'
import {
  readWorkerChart,
  readWorkerImage,
  writeWorkerChart,
  writeWorkerImage
} from '../db/hosts/worker-image-store'
import { MASKED_POOL_LINK, renderPoolInstallCommand } from './pool-install-command'
import { renderPoolChartValues } from './pool-chart-values'
import { poolChartDrift } from './pool-upgrade-command'
import { forgetPoolController, poolManagerStatus } from './pool-manager/on-demand-pool-controller'
import {
  onDemandSettings,
  poolMode
} from '#shared/orchestration/worker-join/pool-on-demand-settings'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { WORKER_IMAGE_DIGEST } from '#shared/orchestration/worker-join/worker-join-params'
import { ownAppVersion } from '../hosts/host-registry'
import { pinWorkerChart } from '#shared/orchestration/worker-join/worker-chart-pin'

export type OwnerContext = Pick<RpcContext, 'orchestrationCaller' | 'clientKind'>

export const NO_EFFECTS = { effectsApplied: false }

/** Pools admit machines and their chart carries a join link: the owner's act, never an agent's. */
export function refuseNonOwner(ctx: OwnerContext): void {
  if (ctx.orchestrationCaller) {
    throw new OrchestrationError(
      'forbidden',
      'Joinable pools are managed by you outside an agent session. No effects were applied.',
      NO_EFFECTS
    )
  }
}

export function poolOrThrow(runtime: OrcaRuntimeService, name: string): JoinablePool {
  const pool = getJoinablePool(runtime.parts.orchestration.getOrchestrationDb(), name)
  if (!pool) {
    throw new OrchestrationError(
      WORKER_JOIN_ERROR_CODES.poolUnknown,
      `No joinable pool named ${name}. No effects were applied.`,
      NO_EFFECTS
    )
  }
  return pool
}

export async function createJoinablePoolAsOwner(
  runtime: OrcaRuntimeService,
  input: JoinablePoolInput,
  ctx: OwnerContext
): Promise<JoinablePoolDetails> {
  refuseWhenWorkerFleetOff(runtime, 'Joinable pools')
  refuseNonOwner(ctx)
  const db = runtime.parts.orchestration.getOrchestrationDb()
  if (getHostPool(db, input.name)) {
    throw new OrchestrationError(
      'invalid_argument',
      `${input.name} is already an elastic pool; give the joinable pool another name. No effects were applied.`,
      NO_EFFECTS
    )
  }
  // Refuses before storing anything when the coordinator has only a public address.
  const coordinator = await resolveCoordinatorJoinEndpoint(runtime)
  const pool = createJoinablePool(db, normalizedInput(input))
  return poolDetails(runtime, pool, coordinator)
}

/** on-demand pools keep their settings whole; their seats follow max pods (the manager aside). */
export function normalizedInput(input: JoinablePoolInput): JoinablePoolInput {
  if (poolMode(input) !== 'on-demand') {
    return input
  }
  const onDemand = onDemandSettings(input)
  return { ...input, mode: 'on-demand', onDemand, maxMembers: Math.min(64, onDemand.maxPods) }
}

export function poolDetails(
  runtime: OrcaRuntimeService,
  pool: JoinablePool,
  coordinator: JoinablePoolDetails['coordinator']
): JoinablePoolDetails {
  const db = runtime.parts.orchestration.getOrchestrationDb()
  if (poolMode(pool) !== 'on-demand') {
    return { pool, coordinator, members: countActiveMembers(db, pool.name) }
  }
  const manager = poolManagerStatus(pool.name)
  return {
    pool,
    coordinator,
    members: manager?.pods.length ?? 0,
    manager,
    needsHelmUpgrade: poolChartDrift(pool, manager?.chart ?? null)
  }
}

export async function listJoinablePoolDetails(
  runtime: OrcaRuntimeService
): Promise<JoinablePoolListResult> {
  refuseWhenWorkerFleetOff(runtime, 'Joinable pools')
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const pools = listJoinablePools(db)
  const image = await workerImageStatus(runtime)
  if (pools.length === 0) {
    return { pools: [], ...image }
  }
  const coordinator = await resolveCoordinatorJoinEndpoint(runtime)
  return {
    pools: pools.map((pool) => poolDetails(runtime, pool, coordinator)),
    ...image
  }
}

export type WorkerImageStatus = {
  workerImage: WorkerImage | null
  workerChart: WorkerChart | null
  coordinatorVersion?: string
}

function builtInWorkerImage(): string | null {
  const image = typeof ORCA_DEFAULT_WORKER_IMAGE === 'string' ? ORCA_DEFAULT_WORKER_IMAGE : ''
  return WORKER_IMAGE_DIGEST.test(image) ? image : null
}

/** The coordinator's setting, else the image this release was built with. */
export async function workerImageStatus(runtime: OrcaRuntimeService): Promise<WorkerImageStatus> {
  const coordinatorVersion = (await ownAppVersion(runtime)) ?? undefined
  const set = readWorkerImage(runtime.parts.orchestration.getOrchestrationDb())
  const built = builtInWorkerImage()
  const workerImage: WorkerImage | null = set
    ? { ...set, source: 'setting' }
    : built
      ? { image: built, version: coordinatorVersion ?? null, source: 'build' }
      : null
  return {
    workerImage,
    workerChart: workerChartOf(runtime),
    ...(coordinatorVersion ? { coordinatorVersion } : {})
  }
}

export function workerChartOf(runtime: OrcaRuntimeService): WorkerChart | null {
  const set = readWorkerChart(runtime.parts.orchestration.getOrchestrationDb())
  if (set) {
    const pinned = pinWorkerChart(set.ref, set.version)
    return pinned ? { ...pinned, source: 'setting' } : null
  }
  const ref = typeof ORCA_DEFAULT_WORKER_CHART === 'string' ? ORCA_DEFAULT_WORKER_CHART : ''
  // The build pins the chart its delivery published (ref:tag); the app version may be newer.
  const pinned = ref.startsWith('oci://') ? pinWorkerChart(ref, null) : null
  return pinned ? { ...pinned, source: 'build' } : null
}

export async function setWorkerChartAsOwner(
  runtime: OrcaRuntimeService,
  params: { ref: string; version: string } | { ref: null },
  ctx: OwnerContext
): Promise<WorkerImageStatus> {
  refuseWhenWorkerFleetOff(runtime, 'Worker charts')
  refuseNonOwner(ctx)
  writeWorkerChart(
    runtime.parts.orchestration.getOrchestrationDb(),
    params.ref === null ? null : { ref: params.ref, version: params.version }
  )
  return workerImageStatus(runtime)
}

/** One helm command that installs the pool and its join Secret; mints a pool link, which only this
 *  answer carries. Earlier links stay valid until the owner rotates them. A preview mints nothing
 *  and masks the links, so the command can be shown. */
export async function joinablePoolInstallCommandAsOwner(
  runtime: OrcaRuntimeService,
  name: string,
  ctx: OwnerContext,
  preview = false
): Promise<JoinablePoolInstallCommand> {
  refuseWhenWorkerFleetOff(runtime, 'Joinable pools')
  refuseNonOwner(ctx)
  const pool = poolOrThrow(runtime, name)
  const chart = workerChartOf(runtime)
  if (!chart) {
    throw new OrchestrationError(
      'unsupported',
      'This coordinator knows no worker chart: set one with `orca orchestration worker-chart-set --chart oci://<registry>/<path>/orca-worker-pool --chart-version <version>`. No effects were applied.',
      NO_EFFECTS
    )
  }
  const coordinator = await resolveCoordinatorJoinEndpoint(runtime)
  const links = preview
    ? {
        link: MASKED_POOL_LINK,
        managerLink: poolMode(pool) === 'on-demand' ? MASKED_POOL_LINK : null
      }
    : mintPoolLinks(runtime.parts.orchestration.getOrchestrationDb(), pool, coordinator)
  return {
    command: renderPoolInstallCommand(pool, coordinator, chart, links.link, links.managerLink)
  }
}

/** The pool's values.yaml for a Secret managed elsewhere (GitOps); nothing is minted. */
export async function joinablePoolValuesAsOwner(
  runtime: OrcaRuntimeService,
  name: string,
  ctx: OwnerContext
): Promise<JoinablePoolValues> {
  refuseWhenWorkerFleetOff(runtime, 'Joinable pools')
  refuseNonOwner(ctx)
  const pool = poolOrThrow(runtime, name)
  const chartDir = await resolvePoolChartDir()
  if (!chartDir) {
    throw new OrchestrationError(
      'unsupported',
      'This Orca install has no worker pool chart. No effects were applied.',
      NO_EFFECTS
    )
  }
  const coordinator = await resolveCoordinatorJoinEndpoint(runtime)
  const chartValues = await readFile(join(chartDir, 'values.yaml'), 'utf-8')
  return {
    fileName: `${pool.name}-values.yaml`,
    yaml: renderPoolChartValues(chartValues, pool, coordinator)
  }
}

/** The image pools without their own use; set by the owner (or the delivery that builds it). */
export async function setWorkerImageAsOwner(
  runtime: OrcaRuntimeService,
  params: { image: string | null; version?: string | null },
  ctx: OwnerContext
): Promise<WorkerImageStatus> {
  refuseWhenWorkerFleetOff(runtime, 'Worker images')
  refuseNonOwner(ctx)
  writeWorkerImage(
    runtime.parts.orchestration.getOrchestrationDb(),
    params.image,
    params.version ?? null
  )
  return workerImageStatus(runtime)
}

export type JoinablePoolDeleteResult = {
  deleted: boolean
  revokedLinks: number
  retiredMembers: number
}

/** Stops new joins first, then drains and retires the members, then forgets the pool. */
export async function deleteJoinablePoolAsOwner(
  runtime: OrcaRuntimeService,
  name: string,
  ctx: OwnerContext
): Promise<JoinablePoolDeleteResult> {
  refuseWhenWorkerFleetOff(runtime, 'Joinable pools')
  refuseNonOwner(ctx)
  poolOrThrow(runtime, name)
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const revokedLinks = revokePoolLinks(db, name)
  const retiredMembers = await retirePoolMembers(runtime, name)
  forgetPoolController(name)
  return { deleted: deleteJoinablePool(db, name), revokedLinks, retiredMembers }
}

/** The chart, values and a join Secret with a freshly minted pool link, as one archive. */
export async function joinablePoolBundleAsOwner(
  runtime: OrcaRuntimeService,
  name: string,
  ctx: OwnerContext
): Promise<JoinablePoolBundle> {
  refuseWhenWorkerFleetOff(runtime, 'Joinable pools')
  refuseNonOwner(ctx)
  if (ctx.clientKind === 'mobile') {
    throw new OrchestrationError(
      'forbidden',
      'The pool chart downloads on a computer; on the phone, copy the pool details instead. No effects were applied.',
      NO_EFFECTS
    )
  }
  const pool = poolOrThrow(runtime, name)
  const chartDir = await resolvePoolChartDir()
  if (!chartDir) {
    throw new OrchestrationError(
      'unsupported',
      'This Orca install has no worker pool chart. No effects were applied.',
      NO_EFFECTS
    )
  }
  const coordinator = await resolveCoordinatorJoinEndpoint(runtime)
  const db = runtime.parts.orchestration.getOrchestrationDb()
  // One live link per pool: a new download revokes the earlier ones; joined members keep their seats.
  revokePoolLinks(db, pool.name)
  const minted = mintPoolLinks(db, pool, coordinator)
  return buildPoolBundle({ pool, coordinator, ...minted, chartDir })
}
