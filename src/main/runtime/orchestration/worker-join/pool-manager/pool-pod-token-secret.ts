import { createHash, randomBytes } from 'node:crypto'
import type { PoolPodCreate } from '../../../../../shared/orchestration/worker-join/pool-pod-plan'
import type { K8sCall } from './k8s-in-cluster-client'
import { isRecord } from '../../../../../shared/agent-status/child-work/agent-status-child-work-value-guards'
import {
  createPoolPod,
  deletePoolPod,
  POOL_LABEL,
  ROLE_LABEL,
  TOKEN_ANNOTATION,
  type PoolManagerScope
} from './pool-manager-pods'

/** Read by the pod's Orca (podJoinToken) when it joins. */
const POD_TOKEN_FILE_ENV = 'ORCA_POD_TOKEN_FILE'
const TOKEN_DIR = '/etc/orca-pod'
const TOKEN_VOLUME = 'pod-token'

type Obj = Record<string, unknown>

function podTokenHash(token: string): string {
  return createHash('sha256').update(token).digest('hex')
}

/** A fresh one-time token for one pod; a remade pod (same volume) gets a new one. */
function mintPodToken(): { token: string; hash: string } {
  const token = randomBytes(32).toString('base64url')
  return { token, hash: podTokenHash(token) }
}

/** Named by the token's hash, so a remade pod never meets its predecessor's Secret. */
function podTokenSecretName(pod: string, hash: string): string {
  return `${pod}-token-${hash.slice(0, 8)}`
}

/** The pod manifest with its token Secret mounted into the first container and the hash annotated. */
function withPodToken(manifest: Obj, name: string, hash: string): Obj {
  const metadata = isRecord(manifest.metadata) ? manifest.metadata : {}
  const spec = isRecord(manifest.spec) ? manifest.spec : {}
  const containers = (Array.isArray(spec.containers) ? spec.containers : []).map((c, i) => {
    if (i !== 0 || !isRecord(c)) {
      return c
    }
    const mounts = Array.isArray(c.volumeMounts) ? c.volumeMounts : []
    const env = Array.isArray(c.env) ? c.env : []
    return {
      ...c,
      volumeMounts: [...mounts, { name: TOKEN_VOLUME, mountPath: TOKEN_DIR, readOnly: true }],
      env: [...env, { name: POD_TOKEN_FILE_ENV, value: `${TOKEN_DIR}/token` }]
    }
  })
  const volumes = Array.isArray(spec.volumes) ? spec.volumes : []
  const secret = { secretName: podTokenSecretName(name, hash), defaultMode: 0o400 }
  return {
    ...manifest,
    metadata: {
      ...metadata,
      annotations: {
        ...(isRecord(metadata.annotations) ? metadata.annotations : {}),
        [TOKEN_ANNOTATION]: hash
      }
    },
    spec: { ...spec, containers, volumes: [...volumes, { name: TOKEN_VOLUME, secret }] }
  }
}

/** Makes the pod with a fresh token, then the token's Secret; a pod left without one is deleted. */
export async function createTokenedPod(
  k8s: K8sCall,
  scope: PoolManagerScope,
  create: PoolPodCreate
): Promise<string> {
  const minted = mintPodToken()
  const pod = await createPoolPod(k8s, scope, create, (manifest, name) =>
    withPodToken(manifest, name, minted.hash)
  )
  try {
    await createPodTokenSecret(k8s, scope, pod, minted)
  } catch (error) {
    await deletePoolPod(k8s, scope, pod.name).catch(() => undefined)
    throw error
  }
  return pod.name
}

/** The token's Secret, owned by its pod: Kubernetes removes it with the pod. */
async function createPodTokenSecret(
  k8s: K8sCall,
  scope: PoolManagerScope,
  pod: { name: string; uid: string },
  minted: { token: string; hash: string }
): Promise<void> {
  await k8s({
    method: 'POST',
    path: `/api/v1/namespaces/${encodeURIComponent(scope.namespace)}/secrets`,
    body: {
      apiVersion: 'v1',
      kind: 'Secret',
      type: 'Opaque',
      metadata: {
        name: podTokenSecretName(pod.name, minted.hash),
        namespace: scope.namespace,
        labels: { [POOL_LABEL]: scope.pool, [ROLE_LABEL]: 'pod-token' },
        ownerReferences: [{ apiVersion: 'v1', kind: 'Pod', name: pod.name, uid: pod.uid }]
      },
      stringData: { token: minted.token }
    }
  })
}
