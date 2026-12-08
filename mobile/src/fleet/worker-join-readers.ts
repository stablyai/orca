import * as z from 'zod'
import {
  HOST_TRUST_TIERS,
  WORK_WEIGHTS
} from '../../../src/shared/orchestration/hosts/host-registry-contract'
import {
  JOIN_LINK_KINDS,
  JOINED_WORKER_STATES,
  type JoinLinkSummary,
  type JoinablePoolDetails,
  type JoinedWorker,
  type WorkerImage,
  type WorkerJoinLinkCreateResult
} from '../../../src/shared/orchestration/worker-join/worker-join-contract'

// The phone reads the coordinator's worker-join answers through these; extra fields pass.
const LinkSummary = z
  .object({
    id: z.string(),
    kind: z.enum(JOIN_LINK_KINDS),
    pool: z.string().nullable(),
    label: z.string().nullable(),
    trust: z.enum(HOST_TRUST_TIERS),
    uses: z.number(),
    maxUses: z.number().nullable(),
    createdAt: z.string(),
    expiresAt: z.string().nullable(),
    revokedAt: z.string().nullable()
  })
  .passthrough()

const Worker = z
  .object({
    environmentId: z.string(),
    name: z.string(),
    installationId: z.string(),
    machineKey: z.string(),
    pool: z.string().nullable(),
    linkId: z.string(),
    state: z.enum(JOINED_WORKER_STATES),
    connected: z.boolean(),
    joinedAt: z.string(),
    retiredAt: z.string().nullable()
  })
  .passthrough()

const PoolDetails = z
  .object({
    pool: z
      .object({
        name: z.string(),
        maxMembers: z.number(),
        memberMaxWorkers: z.number().nullable(),
        accepts: z.array(z.enum(WORK_WEIGHTS)),
        labels: z.record(z.string(), z.string()),
        trust: z.enum(HOST_TRUST_TIERS),
        size: z.object({
          cpu: z.number(),
          memoryMib: z.number(),
          ephemeralMib: z.number().optional().default(0)
        }),
        image: z.string(),
        namespace: z.string(),
        persistentStorage: z.boolean().optional(),
        storageClass: z.string().nullable(),
        storageGib: z.number(),
        createdAt: z.string()
      })
      .passthrough(),
    coordinator: z
      .object({ addresses: z.array(z.string()), port: z.number(), publicKeyB64: z.string() })
      .passthrough(),
    members: z.number()
  })
  .passthrough()

const LinkList = z.object({ links: z.array(LinkSummary) }).passthrough()
const WorkerList = z.object({ workers: z.array(Worker) }).passthrough()
const PoolList = z.object({ pools: z.array(PoolDetails) }).passthrough()
const LinkCreate = z.object({ link: z.string(), summary: LinkSummary }).passthrough()

/** null for an answer this build can't read. */
export function readJoinLinks(value: unknown): JoinLinkSummary[] | null {
  const parsed = LinkList.safeParse(value)
  return parsed.success ? parsed.data.links : null
}

export function readJoinedWorkers(value: unknown): JoinedWorker[] | null {
  const parsed = WorkerList.safeParse(value)
  return parsed.success ? parsed.data.workers : null
}

export function readJoinablePools(value: unknown): JoinablePoolDetails[] | null {
  const parsed = PoolList.safeParse(value)
  return parsed.success ? parsed.data.pools : null
}

const WorkerImageStatus = z
  .object({
    workerImage: z
      .object({
        image: z.string(),
        version: z.string().nullable(),
        source: z.enum(['setting', 'build'])
      })
      .nullable()
      .optional(),
    coordinatorVersion: z.string().optional()
  })
  .passthrough()

/** The pool list's worker image and coordinator version; null fields when an older coordinator sent none. */
export function readWorkerImageStatus(value: unknown): {
  workerImage: WorkerImage | null
  coordinatorVersion: string | null
} {
  const parsed = WorkerImageStatus.safeParse(value)
  return {
    workerImage: parsed.success ? (parsed.data.workerImage ?? null) : null,
    coordinatorVersion: parsed.success ? (parsed.data.coordinatorVersion ?? null) : null
  }
}

const InstallCommand = z.object({ command: z.string() }).passthrough()

export function readInstallCommand(value: unknown): string | null {
  const parsed = InstallCommand.safeParse(value)
  return parsed.success ? parsed.data.command : null
}

export function readJoinLinkCreated(value: unknown): WorkerJoinLinkCreateResult | null {
  const parsed = LinkCreate.safeParse(value)
  return parsed.success ? parsed.data : null
}
