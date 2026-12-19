import { isIPv6 } from 'node:net'
import { parseDocument, stringify } from 'yaml'
import type {
  CoordinatorJoinEndpoint,
  JoinablePool
} from '../../../../shared/orchestration/worker-join/worker-join-contract'
import { poolMode } from '../../../../shared/orchestration/worker-join/pool-on-demand-settings'

/** The pool's chart values, its join Secret and the README; the link goes only into the Secret. */

export const JOIN_SECRET_KEY = 'link'
/** The on-demand manager's own link; only the manager mounts this key. */
export const MANAGER_JOIN_SECRET_KEY = 'manager-link'

export function joinSecretName(pool: Pick<JoinablePool, 'name'>): string {
  return `${pool.name}-join`
}

function splitImage(image: string): { repository: string; digest: string } {
  const at = image.lastIndexOf('@')
  if (at <= 0) {
    throw new Error('Pool image must be repository@sha256:<digest>')
  }
  return { repository: image.slice(0, at), digest: image.slice(at + 1) }
}

function poolResources(size: JoinablePool['size']): Record<string, Record<string, string>> {
  const memory = `${size.memoryMib}Mi`
  const ephemeral: Record<string, string> =
    size.ephemeralMib > 0 ? { 'ephemeral-storage': `${size.ephemeralMib}Mi` } : {}
  return {
    requests: { cpu: String(size.cpu), memory, ...ephemeral },
    limits: { memory, ...ephemeral }
  }
}

/** This pool's chart values as paths and values; the link is never one of them. */
export function poolChartSettings(
  pool: JoinablePool,
  coordinator: CoordinatorJoinEndpoint
): [string[], unknown][] {
  return [
    [['coordinator', 'address'], coordinator.addresses[0] ?? ''],
    [['coordinator', 'port'], coordinator.port],
    [['coordinator', 'publicKey'], coordinator.publicKeyB64],
    [['pool', 'name'], pool.name],
    [['join', 'key'], JOIN_SECRET_KEY],
    ...poolChartOwnSettings(pool)
  ]
}

/** The values only helm can change (Orca's live settings aside); an upgrade sets the changed ones. */
export function poolChartOwnSettings(pool: JoinablePool): [string[], unknown][] {
  const image = splitImage(pool.image)
  const onDemand = poolMode(pool) === 'on-demand'
  return [
    [['mode'], poolMode(pool)],
    ...(onDemand
      ? []
      : ([
          [['replicas'], pool.maxMembers],
          [['resources'], poolResources(pool.size)]
        ] satisfies [string[], unknown][])),
    [['image', 'repository'], image.repository],
    [['image', 'digest'], image.digest],
    [['persistence', 'enabled'], pool.persistentStorage ?? true],
    [['persistence', 'storageClass'], pool.storageClass ?? ''],
    [['persistence', 'size'], `${pool.storageGib}Gi`],
    ...(onDemand && pool.volumeOnRetire
      ? ([[['persistence', 'onRetire'], pool.volumeOnRetire]] satisfies [string[], unknown][])
      : []),
    ...(onDemand && pool.managerCpu !== undefined
      ? ([[['manager', 'resources', 'requests', 'cpu'], String(pool.managerCpu)]] satisfies [
          string[],
          unknown
        ][])
      : []),
    ...(onDemand && pool.managerMemoryMib !== undefined
      ? ([
          [['manager', 'resources', 'requests', 'memory'], `${pool.managerMemoryMib}Mi`],
          [['manager', 'resources', 'limits', 'memory'], `${pool.managerMemoryMib}Mi`]
        ] satisfies [string[], unknown][])
      : []),
    ...(pool.networkPolicy !== undefined
      ? ([[['networkPolicy', 'enabled'], pool.networkPolicy]] satisfies [string[], unknown][])
      : [])
  ]
}

/** The chart's own values.yaml with this pool's values set in place, so its comments stay; the
 *  link is read from the Secret you manage (join-secret.yaml, or your secret manager). */
export function renderPoolChartValues(
  chartValuesYaml: string,
  pool: JoinablePool,
  coordinator: CoordinatorJoinEndpoint
): string {
  const doc = parseDocument(chartValuesYaml)
  const set: [string[], unknown][] = [
    ...poolChartSettings(pool, coordinator),
    [['join', 'existingSecret'], joinSecretName(pool)]
  ]
  for (const [path, value] of set) {
    doc.setIn(path, doc.createNode(value))
  }
  return doc.toString()
}

/** The namespace and the Secret holding the link; applied once, or moved into a secret manager. */
export function renderJoinSecretManifest(
  pool: JoinablePool,
  link: string,
  managerLink: string | null
): string {
  // The chart's pods meet the restricted Pod Security Standard; the namespace enforces it.
  const namespace = {
    apiVersion: 'v1',
    kind: 'Namespace',
    metadata: {
      name: pool.namespace,
      labels: { 'pod-security.kubernetes.io/enforce': 'restricted' }
    }
  }
  const secret = {
    apiVersion: 'v1',
    kind: 'Secret',
    metadata: {
      name: joinSecretName(pool),
      namespace: pool.namespace,
      labels: { 'app.kubernetes.io/part-of': pool.name }
    },
    type: 'Opaque',
    stringData: {
      [JOIN_SECRET_KEY]: link,
      ...(managerLink ? { [MANAGER_JOIN_SECRET_KEY]: managerLink } : {})
    }
  }
  return [
    '# The join link of this pool. Apply it or keep it in your secret manager; never commit it.',
    stringify(namespace).trimEnd(),
    '---',
    stringify(secret)
  ].join('\n')
}

export function renderPoolReadme(pool: JoinablePool, coordinator: CoordinatorJoinEndpoint): string {
  const host = coordinator.addresses[0] ?? ''
  const address = `${isIPv6(host) ? `[${host}]` : host}:${coordinator.port}`
  return `# Orca worker pool ${pool.name}

Members of this pool join the Orca coordinator at ${address} and dial out to it, so they need no
Service, load balancer or address of their own.

\`\`\`sh
kubectl apply -f join-secret.yaml
helm upgrade --install ${pool.name} ./chart --namespace ${pool.namespace}
\`\`\`

- \`join-secret.yaml\` holds the join link. Keep it out of git: apply it as is, or put its \`${JOIN_SECRET_KEY}\` value into
  your secret manager as Secret \`${joinSecretName(pool)}\` in namespace \`${pool.namespace}\`.${
    poolMode(pool) === 'on-demand'
      ? ` Its \`${MANAGER_JOIN_SECRET_KEY}\` value is the pool manager's own link; only the manager mounts it.`
      : ''
  }
- \`chart/values.yaml\` has no secret, so the chart can live in git and be deployed by Argo CD or Flux.
- Scale with \`--set replicas=N\`; the pool has ${pool.maxMembers} seats (one per pod). ${
    pool.persistentStorage === false
      ? 'Pods use temporary disk: a restarted pod starts empty, takes its old seat again and its work moves to another host.'
      : 'A member keeps its seat and its work across restarts while its volume stays.'
  }
- The image is fixed in \`chart/values.yaml\`. To move to a newer one, download the chart again from Orca (it carries
  the pool's image; "Use current worker image" on the pool in Orca sets the coordinator's) and run the
  \`helm upgrade\` above.
- To take a member away, drain or remove it in Orca and scale down. A member removed without scaling down is
  retired and does not join again.
- Downloading the chart again from Orca makes a new link and revokes the pool's earlier links; members that
  already joined keep their seats.
- \`podDisruptionBudget.maxUnavailable\` is 1, so node drains and upgrades go one member at a time. An evicted
  member's running turn resumes elsewhere; drain the member in Orca first for a clean move.
`
}
