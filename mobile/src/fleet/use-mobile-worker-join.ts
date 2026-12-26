import { useCallback, useEffect, useState } from 'react'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { RpcRefusedError } from '../transport/rpc/rpc-refused-error'
import type {
  JoinLinkSummary,
  JoinablePoolDetails,
  JoinablePoolInput,
  JoinedWorker,
  WorkerJoinLinkCreateResult
} from '../../../src/shared/orchestration/worker-join/worker-join-contract'
import { workerJoinFailureText } from '../../../src/shared/orchestration/fleet-dashboard/worker-join-display'
import type { FleetTranslate } from '../../../src/shared/orchestration/fleet-dashboard/fleet-dashboard-text'
import {
  joinablePoolCreate,
  joinablePoolDelete,
  joinablePoolList,
  joinablePoolInstallCommand,
  joinablePoolUpdate,
  joinablePoolUpgradeCommand,
  joinedWorkerList,
  joinedWorkerRemove,
  workerJoinLinkCreate,
  workerJoinLinkList,
  workerJoinLinkRevoke
} from './worker-join-operations'
import {
  readJoinLinkCreated,
  readJoinLinks,
  readJoinablePools,
  readJoinedWorkers,
  readInstallCommand,
  readWorkerImageStatus
} from './worker-join-readers'
import { errorMessage } from '../../../src/shared/errors/error-message'

const ON_DEMAND_REFRESH_MS = 10_000

export type MobileWorkerJoin = {
  links: JoinLinkSummary[] | null
  workers: JoinedWorker[] | null
  pools: JoinablePoolDetails[] | null
  /** What a new pool's image is prefilled with, and the coordinator's version. */
  image: ReturnType<typeof readWorkerImageStatus>
  reload: () => void
  /** The link is returned once; the sheet shows it masked and copies it on request. */
  createLink: (ttlSeconds: number) => Promise<WorkerJoinLinkCreateResult | null>
  revokeLink: (id: string) => Promise<boolean>
  removeWorker: (environmentId: string) => Promise<boolean>
  createPool: (pool: JoinablePoolInput) => Promise<boolean>
  /** Saves every setting; the manager's apply now, chart values wait for helm. */
  updatePool: (pool: JoinablePoolInput) => Promise<boolean>
  /** `helm upgrade --reuse-values` with what changed; null when refused. */
  readUpgradeCommand: (pool: string) => Promise<string | null>
  deletePool: (name: string) => Promise<boolean>
  /** One helm command holding a fresh pool link; copied, never shown. null when refused. */
  readInstallCommand: (pool: string) => Promise<string | null>
  /** The same command with its pool links masked; mints nothing. */
  readInstallCommandPreview: (pool: string) => Promise<string | null>
}

/** Join links, joined workers and joinable pools of the paired coordinator. */
export function useMobileWorkerJoin(
  client: RpcClient | null,
  /** Changes with the fleet snapshot, so the lists follow joins and removals. */
  revision: string | null,
  t: FleetTranslate,
  showToast: (message: string) => void
): MobileWorkerJoin {
  const [links, setLinks] = useState<JoinLinkSummary[] | null>(null)
  const [workers, setWorkers] = useState<JoinedWorker[] | null>(null)
  const [pools, setPools] = useState<JoinablePoolDetails[] | null>(null)
  const [image, setImage] = useState(() => readWorkerImageStatus(null))
  const [tick, setTick] = useState(0)
  useEffect(() => {
    if (!client) {
      return
    }
    let live = true
    const read = async <T>(
      load: () => Promise<unknown>,
      parse: (value: unknown) => T[] | null,
      set: (items: T[] | null) => void
    ): Promise<void> => {
      try {
        const items = parse(await load())
        if (live) {
          set(items)
        }
      } catch {
        if (live) {
          set(null)
        }
      }
    }
    void read(
      async () => workerJoinLinkList.interpret(await workerJoinLinkList.request(client, {})),
      readJoinLinks,
      setLinks
    )
    void read(
      async () => joinedWorkerList.interpret(await joinedWorkerList.request(client, {})),
      readJoinedWorkers,
      setWorkers
    )
    void read(
      async () => joinablePoolList.interpret(await joinablePoolList.request(client, {})),
      (value) => {
        setImage(readWorkerImageStatus(value))
        return readJoinablePools(value)
      },
      setPools
    )
    return () => {
      live = false
    }
  }, [client, revision, tick])
  const reload = useCallback(() => setTick((n) => n + 1), [])
  // On-demand pools change by themselves (pods start, end, queue): re-read while one is listed.
  const hasOnDemand = pools?.some((p) => p.pool.mode === 'on-demand') ?? false
  useEffect(() => {
    if (!client || !hasOnDemand) {
      return
    }
    const timer = setInterval(() => setTick((n) => n + 1), ON_DEMAND_REFRESH_MS)
    return () => clearInterval(timer)
  }, [client, hasOnDemand])
  const run = useCallback(
    async <T>(call: (client: RpcClient) => Promise<T>): Promise<{ value: T } | null> => {
      if (!client) {
        return null
      }
      try {
        return { value: await call(client) }
      } catch (error) {
        const code = error instanceof RpcRefusedError ? error.code : null
        const message = errorMessage(error)
        showToast(workerJoinFailureText(t, code, message))
        return null
      } finally {
        reload()
      }
    },
    [client, reload, showToast, t]
  )
  return {
    links,
    workers,
    pools,
    image,
    reload,
    createLink: async (ttlSeconds) => {
      const created = await run(async (c) =>
        workerJoinLinkCreate.interpret(
          await workerJoinLinkCreate.request(c, { kind: 'host', trust: 'restricted', ttlSeconds })
        )
      )
      const result = created ? readJoinLinkCreated(created.value) : null
      if (created && !result) {
        showToast(
          t(
            'fleet.page.unreadable',
            'The coordinator answered in a form this Orca cannot read. Update Orca on both sides.'
          )
        )
      }
      return result
    },
    revokeLink: async (id) =>
      (await run(async (c) =>
        workerJoinLinkRevoke.interpret(await workerJoinLinkRevoke.request(c, { id }))
      )) !== null,
    removeWorker: async (host) =>
      (await run(async (c) =>
        joinedWorkerRemove.interpret(await joinedWorkerRemove.request(c, { host }))
      )) !== null,
    createPool: async (pool) =>
      (await run(async (c) =>
        joinablePoolCreate.interpret(await joinablePoolCreate.request(c, { pool }))
      )) !== null,
    updatePool: async (pool) =>
      (await run(async (c) =>
        joinablePoolUpdate.interpret(await joinablePoolUpdate.request(c, { pool }))
      )) !== null,
    readUpgradeCommand: async (pool) => {
      const answer = await run(async (c) =>
        joinablePoolUpgradeCommand.interpret(await joinablePoolUpgradeCommand.request(c, { pool }))
      )
      return answer ? readInstallCommand(answer.value) : null
    },
    deletePool: async (pool) =>
      (await run(async (c) =>
        joinablePoolDelete.interpret(await joinablePoolDelete.request(c, { pool }))
      )) !== null,
    readInstallCommand: async (pool) => {
      const answer = await run(async (c) =>
        joinablePoolInstallCommand.interpret(await joinablePoolInstallCommand.request(c, { pool }))
      )
      return answer ? readInstallCommand(answer.value) : null
    },
    readInstallCommandPreview: async (pool) => {
      const answer = await run(async (c) =>
        joinablePoolInstallCommand.interpret(
          await joinablePoolInstallCommand.request(c, { pool, preview: true })
        )
      )
      return answer ? readInstallCommand(answer.value) : null
    }
  }
}
