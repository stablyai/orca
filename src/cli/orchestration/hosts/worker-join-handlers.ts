import { readFile } from 'node:fs/promises'
import type { CommandHandler } from '../../dispatch/dispatch'
import { getOptionalStringFlag } from '../../arguments/flags'
import { readStdin } from '../../arguments/flag-or-stdin-payload'
import { printResult } from '../../output/command-result-output'
import { RuntimeClientError } from '../../runtime/connection/types'
import { WORKER_JOIN_METHODS } from '../../../shared/orchestration/worker-join/worker-join-methods'
import type {
  JoinedWorkerListResult,
  WorkerChart,
  WorkerImage,
  WorkerJoinLinkListResult
} from '../../../shared/orchestration/worker-join/worker-join-contract'

/** The link comes from a file or stdin, never argv: argv shows in `ps` to every user. `-` names stdin. */
async function readLink(file: string | undefined, source: string | undefined): Promise<string> {
  if (source !== undefined && source !== '-') {
    throw new RuntimeClientError(
      'invalid_argument',
      'The join link never goes on the command line: pipe it on stdin or pass --link-file <path>.'
    )
  }
  const text = file ? await readFile(file, 'utf-8') : await readStdin('join link')
  const link = text.trim()
  if (!link) {
    throw new RuntimeClientError(
      'invalid_argument',
      'No join link given: pipe it on stdin or pass --link-file <path>.'
    )
  }
  return link
}

function formatLinks({ links }: WorkerJoinLinkListResult): string {
  if (links.length === 0) {
    return 'No join links.'
  }
  return links
    .map((l) => {
      const state = l.revokedAt
        ? 'revoked'
        : l.expiresAt && Date.parse(l.expiresAt) <= Date.now()
          ? 'expired'
          : 'active'
      const uses = l.maxUses === null ? `${l.uses} joined` : `${l.uses}/${l.maxUses} used`
      return `${l.id} ${l.kind}${l.pool ? ` pool=${l.pool}` : ''} ${state}, ${uses}, trust ${l.trust}${l.label ? ` - ${l.label}` : ''}`
    })
    .join('\n')
}

function formatWorkers({ workers }: JoinedWorkerListResult): string {
  if (workers.length === 0) {
    return 'No joined workers.'
  }
  return workers
    .map(
      (w) =>
        `${w.name} (${w.environmentId}) ${w.state}${w.connected ? ', connected' : ''}${w.pool ? `, pool ${w.pool}` : ''}, machine ${w.machineKey.slice(0, 8)}`
    )
    .join('\n')
}

type WorkerImageStatus = {
  workerImage: WorkerImage | null
  workerChart?: WorkerChart | null
  coordinatorVersion?: string
}

function imageLine({ workerImage, coordinatorVersion }: WorkerImageStatus): string {
  if (!workerImage) {
    return 'Image: none; set one with `orca orchestration worker-image-set --image <repository@sha256:digest>`.'
  }
  const from =
    workerImage.source === 'setting' ? 'set on this coordinator' : 'built with this release'
  const version = workerImage.version ? `, Orca ${workerImage.version}` : ''
  const differs =
    workerImage.version && coordinatorVersion && workerImage.version !== coordinatorVersion
      ? ` (this coordinator runs ${coordinatorVersion})`
      : ''
  return `Image: ${workerImage.image} (${from}${version})${differs}`
}

function chartLine({ workerChart }: WorkerImageStatus): string {
  if (!workerChart) {
    return 'Chart: none; set one with `orca orchestration worker-chart-set --chart oci://... --chart-version <version>`.'
  }
  const from =
    workerChart.source === 'setting' ? 'set on this coordinator' : 'published with this release'
  return `Chart: ${workerChart.ref} ${workerChart.version} (${from})`
}

function formatWorkerImage(status: WorkerImageStatus): string {
  return `${imageLine(status)}\n${chartLine(status)}`
}

export const WORKER_JOIN_HANDLERS: Record<string, CommandHandler> = {
  join: async ({ flags, client, json }) => {
    const link = await readLink(
      getOptionalStringFlag(flags, 'link-file'),
      getOptionalStringFlag(flags, 'source')
    )
    const result = await client.call<{ started: boolean; reason?: string }>(
      WORKER_JOIN_METHODS.localJoin,
      { link },
      { timeoutMs: 15_000 }
    )
    printResult(result, json, ({ started, reason }) =>
      started
        ? 'Joining the coordinator as a worker; `orca serve` logs say when it is in.'
        : `Not joining (${reason ?? 'unknown'}).`
    )
  },
  leave: async ({ client, json }) => {
    const result = await client.call<{ left: boolean }>(
      WORKER_JOIN_METHODS.localLeave,
      {},
      { timeoutMs: 15_000 }
    )
    printResult(result, json, ({ left }) =>
      left
        ? 'Left the coordinator; this Orca is an ordinary server again.'
        : 'This Orca had not joined a coordinator.'
    )
  },
  'orchestration join-links': async ({ client, json }) => {
    const result = await client.call<WorkerJoinLinkListResult>(WORKER_JOIN_METHODS.linkList, {})
    printResult(result, json, formatLinks)
  },
  'orchestration joined-workers': async ({ client, json }) => {
    const result = await client.call<JoinedWorkerListResult>(WORKER_JOIN_METHODS.workerList, {})
    printResult(result, json, formatWorkers)
  },
  'orchestration worker-image': async ({ client, json }) => {
    const result = await client.call<WorkerImageStatus>(WORKER_JOIN_METHODS.workerImageGet, {})
    printResult(result, json, formatWorkerImage)
  },
  'orchestration worker-image-set': async ({ flags, client, json }) => {
    const clear = flags.has('clear')
    const image = getOptionalStringFlag(flags, 'image')
    if (clear === (image !== undefined)) {
      throw new RuntimeClientError(
        'invalid_argument',
        'Give --image <repository@sha256:digest> or --clear.'
      )
    }
    const result = await client.call<WorkerImageStatus>(WORKER_JOIN_METHODS.workerImageSet, {
      image: clear ? null : image,
      version: getOptionalStringFlag(flags, 'orca-version') ?? null
    })
    printResult(result, json, formatWorkerImage)
  },
  'orchestration worker-chart-set': async ({ flags, client, json }) => {
    const clear = flags.has('clear')
    const ref = getOptionalStringFlag(flags, 'chart')
    const version = getOptionalStringFlag(flags, 'chart-version')
    if (clear ? ref !== undefined : ref === undefined || version === undefined) {
      throw new RuntimeClientError(
        'invalid_argument',
        'Give --chart oci://... with --chart-version <version>, or --clear.'
      )
    }
    const result = await client.call<WorkerImageStatus>(
      WORKER_JOIN_METHODS.workerChartSet,
      clear ? { ref: null } : { ref, version }
    )
    printResult(result, json, formatWorkerImage)
  }
}
