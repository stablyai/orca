import { randomBytes } from 'node:crypto'
import type { JoinablePoolSize } from '../../../../../shared/orchestration/worker-join/worker-join-contract'
import type {
  ObservedPoolPod,
  PoolPodCreate,
  PoolPodProblem
} from '../../../../../shared/orchestration/worker-join/pool-pod-plan'
import type { K8sCall } from './k8s-in-cluster-client'
import { isRecord } from '../../../../../shared/agent-status/child-work/agent-status-child-work-value-guards'

/** Labels and annotations the manager owns its pods and volumes by; a restarted manager finds them again. */
export const POOL_LABEL = 'orca.dev/pool'
export const ROLE_LABEL = 'orca.dev/role'
export const USED_LABEL = 'orca.dev/used'
export const SIZE_ANNOTATION = 'orca.dev/size'
export const DEMAND_ANNOTATION = 'orca.dev/demand'
export const VOLUME_ANNOTATION = 'orca.dev/volume'
/** sha256 (hex) of the pod's one-time join token: what the coordinator checks its join against. */
export const TOKEN_ANNOTATION = 'orca.dev/token-sha256'

/** Where the manager's pods live and what they are made from (the chart's worker pod template). */
export type PoolManagerScope = {
  namespace: string
  pool: string
  /** Pod and volume names start with it (the release's full name). */
  prefix: string
  /** The worker Pod manifest the chart renders, without name, size or home volume. */
  template: Record<string, unknown>
  storageClass: string | null
  storageGib: number
}

type Obj = Record<string, unknown>

function obj(value: unknown): Obj {
  return isRecord(value) ? value : {}
}
function arr(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}
function str(value: unknown): string | null {
  return typeof value === 'string' ? value : null
}

/** A lower-case DNS label: prefix + 5 random characters. */
export function podName(prefix: string): string {
  const suffix = randomBytes(4).toString('hex').slice(0, 5)
  return `${prefix.slice(0, 57)}-${suffix}`
}

function quantities(size: JoinablePoolSize): { requests: Obj; limits: Obj } {
  const requests: Obj = { cpu: String(size.cpu), memory: `${size.memoryMib}Mi` }
  const limits: Obj = { memory: `${size.memoryMib}Mi` }
  if (size.ephemeralMib > 0) {
    requests['ephemeral-storage'] = `${size.ephemeralMib}Mi`
    limits['ephemeral-storage'] = `${size.ephemeralMib}Mi`
  }
  return { requests, limits }
}

/** The worker Pod for one create: the template with its name, labels, size and home volume. */
export function workerPodManifest(
  scope: PoolManagerScope,
  create: PoolPodCreate,
  name: string,
  volume: string | null
): Obj {
  const template = structuredClone(scope.template)
  const metadata = obj(template.metadata)
  const spec = obj(template.spec)
  const containers = arr(spec.containers).map((c, i) =>
    i === 0 ? { ...obj(c), resources: quantities(create.size) } : c
  )
  const volumes = arr(spec.volumes).filter((v) => obj(v).name !== 'home')
  volumes.push(
    volume
      ? { name: 'home', persistentVolumeClaim: { claimName: volume } }
      : { name: 'home', emptyDir: {} }
  )
  return {
    ...template,
    apiVersion: 'v1',
    kind: 'Pod',
    metadata: {
      ...metadata,
      name,
      namespace: scope.namespace,
      labels: {
        ...obj(metadata.labels),
        [POOL_LABEL]: scope.pool,
        [ROLE_LABEL]: 'worker',
        [USED_LABEL]: 'false'
      },
      annotations: {
        ...obj(metadata.annotations),
        [SIZE_ANNOTATION]: JSON.stringify(create.size),
        ...(create.demand ? { [DEMAND_ANNOTATION]: create.demand } : {}),
        ...(volume ? { [VOLUME_ANNOTATION]: volume } : {})
      }
    },
    spec: { ...spec, restartPolicy: 'Never', containers, volumes }
  }
}

export function volumeManifest(scope: PoolManagerScope, name: string): Obj {
  return {
    apiVersion: 'v1',
    kind: 'PersistentVolumeClaim',
    metadata: {
      name,
      namespace: scope.namespace,
      labels: { [POOL_LABEL]: scope.pool, [ROLE_LABEL]: 'volume' }
    },
    spec: {
      accessModes: ['ReadWriteOnce'],
      ...(scope.storageClass ? { storageClassName: scope.storageClass } : {}),
      resources: { requests: { storage: `${scope.storageGib}Gi` } }
    }
  }
}

function sizeOf(annotations: Obj): JoinablePoolSize {
  try {
    const parsed = obj(JSON.parse(str(annotations[SIZE_ANNOTATION]) ?? '{}'))
    const n = (k: string) => {
      const v = parsed[k]
      return typeof v === 'number' ? v : 0
    }
    return { cpu: n('cpu'), memoryMib: n('memoryMib'), ephemeralMib: n('ephemeralMib') }
  } catch {
    return { cpu: 0, memoryMib: 0, ephemeralMib: 0 }
  }
}

const IMAGE_REASONS = new Set([
  'ErrImagePull',
  'ImagePullBackOff',
  'InvalidImageName',
  'ErrImageNeverPull'
])
const CRASH_REASONS = new Set([
  'CrashLoopBackOff',
  'CreateContainerConfigError',
  'CreateContainerError',
  'RunContainerError'
])

/** Why a pod is not running yet, from its conditions and container states. */
export function podProblem(status: Obj): PoolPodProblem | null {
  for (const cs of arr(status.containerStatuses)) {
    const waiting = obj(obj(obj(cs).state).waiting)
    const reason = str(waiting.reason)
    if (reason && IMAGE_REASONS.has(reason)) {
      return { kind: 'image', message: `${reason}: ${str(waiting.message) ?? ''}`.trim() }
    }
    if (reason && CRASH_REASONS.has(reason)) {
      return { kind: 'crash', message: `${reason}: ${str(waiting.message) ?? ''}`.trim() }
    }
  }
  const scheduled = arr(status.conditions)
    .map(obj)
    .find((c) => c.type === 'PodScheduled')
  if (scheduled && scheduled.status === 'False' && scheduled.reason === 'Unschedulable') {
    return { kind: 'no-room', message: str(scheduled.message) ?? 'No node has room for this pod' }
  }
  return null
}

/** One listed Pod as the planner sees it; null for a pod being deleted. */
export function observePod(pod: unknown): ObservedPoolPod | null {
  const metadata = obj(obj(pod).metadata)
  const status = obj(obj(pod).status)
  const name = str(metadata.name)
  if (!name || metadata.deletionTimestamp) {
    return null
  }
  const labels = obj(metadata.labels)
  const annotations = obj(metadata.annotations)
  const phase = str(status.phase)
  const ready = arr(status.conditions)
    .map(obj)
    .some((c) => c.type === 'Ready' && c.status === 'True')
  return {
    name,
    phase: phase === 'Failed' || phase === 'Succeeded' ? 'failed' : ready ? 'running' : 'starting',
    size: sizeOf(annotations),
    createdAtMs: Date.parse(str(metadata.creationTimestamp) ?? '') || Date.now(),
    volume: str(annotations[VOLUME_ANNOTATION]),
    used: labels[USED_LABEL] === 'true',
    demand: str(annotations[DEMAND_ANNOTATION]),
    problem: podProblem(status),
    tokenHash: str(annotations[TOKEN_ANNOTATION])
  }
}

const enc = encodeURIComponent

/** The pool's pods, and the volumes pods still being deleted mount (not free to reuse yet). */
export async function listPoolPods(
  k8s: K8sCall,
  scope: PoolManagerScope
): Promise<{ pods: ObservedPoolPod[]; leavingVolumes: string[] }> {
  const selector = enc(`${POOL_LABEL}=${scope.pool},${ROLE_LABEL}=worker`)
  const list = obj(
    await k8s({
      method: 'GET',
      path: `/api/v1/namespaces/${enc(scope.namespace)}/pods?labelSelector=${selector}`
    })
  )
  const items = arr(list.items)
  const leavingVolumes = items.flatMap((p) => {
    const metadata = obj(obj(p).metadata)
    const volume = str(obj(metadata.annotations)[VOLUME_ANNOTATION])
    return metadata.deletionTimestamp && volume ? [volume] : []
  })
  return { pods: items.flatMap((p) => observePod(p) ?? []), leavingVolumes }
}

export async function listPoolVolumes(k8s: K8sCall, scope: PoolManagerScope): Promise<string[]> {
  const selector = enc(`${POOL_LABEL}=${scope.pool},${ROLE_LABEL}=volume`)
  const list = obj(
    await k8s({
      method: 'GET',
      path: `/api/v1/namespaces/${enc(scope.namespace)}/persistentvolumeclaims?labelSelector=${selector}`
    })
  )
  return arr(list.items).flatMap((v) => {
    const metadata = obj(obj(v).metadata)
    const name = str(metadata.name)
    return name && !metadata.deletionTimestamp ? [name] : []
  })
}

/** Makes the pod (and its fresh volume); returns its name and uid. */
export async function createPoolPod(
  k8s: K8sCall,
  scope: PoolManagerScope,
  create: PoolPodCreate,
  finish: (manifest: Obj, name: string) => Obj = (manifest) => manifest
): Promise<{ name: string; uid: string }> {
  const ns = enc(scope.namespace)
  const name = create.volume && create.volume !== 'new' ? create.volume : podName(scope.prefix)
  const volume = create.volume === 'new' ? name : create.volume
  if (create.volume && create.volume !== 'new') {
    await ownedPath(k8s, scope, 'persistentvolumeclaims', create.volume)
  }
  if (create.volume === 'new') {
    await k8s({
      method: 'POST',
      path: `/api/v1/namespaces/${ns}/persistentvolumeclaims`,
      body: volumeManifest(scope, name)
    })
  }
  const made = await k8s({
    method: 'POST',
    path: `/api/v1/namespaces/${ns}/pods`,
    body: finish(workerPodManifest(scope, create, name, volume), name)
  })
  return { name, uid: str(obj(obj(made).metadata).uid) ?? '' }
}

/** Only objects this pool's manager made (by label) are ever changed or deleted. */
async function ownedPath(
  k8s: K8sCall,
  scope: PoolManagerScope,
  kind: 'pods' | 'persistentvolumeclaims',
  name: string
): Promise<string> {
  const path = `/api/v1/namespaces/${enc(scope.namespace)}/${kind}/${enc(name)}`
  const labels = obj(obj(obj(await k8s({ method: 'GET', path })).metadata).labels)
  if (labels[POOL_LABEL] !== scope.pool) {
    throw new Error(`${name} is not a pod or volume of pool ${scope.pool}`)
  }
  return path
}

export async function deletePoolPod(
  k8s: K8sCall,
  scope: PoolManagerScope,
  name: string
): Promise<void> {
  await k8s({ method: 'DELETE', path: await ownedPath(k8s, scope, 'pods', name) })
}

export async function deletePoolVolume(
  k8s: K8sCall,
  scope: PoolManagerScope,
  name: string
): Promise<void> {
  await k8s({ method: 'DELETE', path: await ownedPath(k8s, scope, 'persistentvolumeclaims', name) })
}

export async function markPoolPod(
  k8s: K8sCall,
  scope: PoolManagerScope,
  name: string,
  used: boolean
): Promise<void> {
  await k8s({
    method: 'PATCH',
    path: await ownedPath(k8s, scope, 'pods', name),
    body: { metadata: { labels: { [USED_LABEL]: used ? 'true' : 'false' } } }
  })
}
