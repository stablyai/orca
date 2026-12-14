import { chmod, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import {
  decodeWorkerJoinLink,
  type WorkerJoinLink
} from '../../../../shared/orchestration/worker-join/worker-join-link'

/** A joined worker's own record of its coordinator (0600 in user data): who it is pinned to and
 *  the credential it resumes its tunnel with. */
export const WORKER_JOIN_STATE_FILE = 'worker-join.json'
/** Where `orca serve --join-file` (or a Secret mount) puts the link for this process. */
export const WORKER_JOIN_FILE_ENV = 'ORCA_WORKER_JOIN_FILE'

const JoinedState = lazyZodSchema(() =>
  z.object({
    v: z.literal(1),
    coordinator: z.object({
      addresses: z.array(z.string()).min(1),
      port: z.number().int(),
      publicKeyB64: z.string()
    }),
    environmentId: z.string().min(1),
    credential: z.string().min(1),
    joinedAt: z.string(),
    /** The coordinator's own paired device here: every other paired device is pruned on each welcome. */
    coordinatorDeviceId: z.string().min(1).optional(),
    /** The highest coordinator term seen; a coordinator of a lower one is refused. */
    coordinatorEpoch: z.number().int().min(1).optional()
  })
)
export type WorkerJoinedState = z.infer<typeof JoinedState>

const statePath = (userDataPath: string): string => join(userDataPath, WORKER_JOIN_STATE_FILE)

export async function readWorkerJoinedState(
  userDataPath: string
): Promise<WorkerJoinedState | null> {
  try {
    const parsed = JoinedState.safeParse(
      JSON.parse(await readFile(statePath(userDataPath), 'utf-8'))
    )
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}

export async function writeWorkerJoinedState(
  userDataPath: string,
  state: WorkerJoinedState
): Promise<void> {
  await mkdir(userDataPath, { recursive: true })
  const path = statePath(userDataPath)
  await writeFile(path, `${JSON.stringify(state)}\n`, { mode: 0o600 })
  await chmod(path, 0o600)
}

export async function clearWorkerJoinedState(userDataPath: string): Promise<void> {
  await rm(statePath(userDataPath), { force: true })
}

/** The link in the join file; null when unset, unreadable or not a join link (never echoed). */
export async function readJoinFileLink(
  env: NodeJS.ProcessEnv = process.env
): Promise<WorkerJoinLink | null> {
  const path = env[WORKER_JOIN_FILE_ENV]?.trim()
  if (!path) {
    return null
  }
  try {
    return decodeWorkerJoinLink(await readFile(path, 'utf-8'))
  } catch {
    return null
  }
}

/** True when this process runs as a worker: joined, or told to join by a join file. Without user
 *  data only the join file counts. */
export async function joinsAsWorker(
  userDataPath: string | null,
  env: NodeJS.ProcessEnv = process.env
): Promise<boolean> {
  return (
    Boolean(env[WORKER_JOIN_FILE_ENV]?.trim()) ||
    (userDataPath !== null && (await readWorkerJoinedState(userDataPath)) !== null)
  )
}
