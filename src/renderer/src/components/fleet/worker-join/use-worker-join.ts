import { errorMessage } from '#shared/errors/error-message'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { installWindowVisibilityInterval } from '@/lib/window-activity/window-visibility-interval'
import { toast } from 'sonner'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import type { RpcMethodName } from '../../../../../shared/rpc-contract/rpc-params-catalog.generated'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import { useTranslate } from '@/i18n/use-translate'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { WORKER_JOIN_METHODS } from '../../../../../shared/orchestration/worker-join/worker-join-methods'
import type {
  JoinLinkKind,
  JoinLinkSummary,
  JoinablePoolBundle,
  JoinablePoolDetails,
  JoinablePoolInput,
  JoinablePoolListResult,
  JoinedWorker,
  JoinedWorkerListResult,
  JoinablePoolInstallCommand,
  JoinablePoolValues,
  WorkerChart,
  WorkerImage,
  WorkerJoinLinkCreateResult,
  WorkerJoinLinkListResult
} from '../../../../../shared/orchestration/worker-join/worker-join-contract'
import type { HostTrustTier } from '../../../../../shared/orchestration/hosts/host-registry-contract'
import { workerJoinFailureText } from '../../../../../shared/orchestration/fleet-dashboard/worker-join-display'

export type WorkerJoinLinkRequest = {
  kind: JoinLinkKind
  pool?: string
  label?: string
  trust?: HostTrustTier
  ttlSeconds?: number
}

/** One list's state: null until read; error when this coordinator could not answer it. */
export type WorkerJoinList<T> = { items: T[] | null; error: string | null }

export type WorkerJoin = {
  links: WorkerJoinList<JoinLinkSummary>
  workers: WorkerJoinList<JoinedWorker>
  pools: WorkerJoinList<JoinablePoolDetails>
  /** What a new pool's image is prefilled with, and this coordinator's version; null until read. */
  image: {
    workerImage: WorkerImage | null
    workerChart: WorkerChart | null
    coordinatorVersion: string | null
  } | null
  reload: () => void
  /** The link is returned once: the caller shows it masked and never stores or logs it. */
  createLink: (request: WorkerJoinLinkRequest) => Promise<WorkerJoinLinkCreateResult | null>
  revokeLink: (id: string) => Promise<boolean>
  removeWorker: (environmentId: string) => Promise<boolean>
  createPool: (pool: JoinablePoolInput) => Promise<JoinablePoolDetails | null>
  /** Saves every setting; the manager applies its own at once, chart values wait for helm. */
  updatePool: (pool: JoinablePoolInput) => Promise<JoinablePoolDetails | null>
  /** `helm upgrade --reuse-values` with what changed; null when refused. */
  readUpgradeCommand: (pool: string) => Promise<string | null>
  deletePool: (name: string) => Promise<boolean>
  /** One helm command holding a fresh pool link: copy it, never show it; null when refused. */
  readInstallCommand: (pool: string) => Promise<string | null>
  /** The same command with its pool links masked; mints nothing. */
  readInstallCommandPreview: (pool: string) => Promise<string | null>
  /** values.yaml for a Secret managed elsewhere; null when refused. */
  readValues: (pool: string) => Promise<JoinablePoolValues | null>
  /** The archive (chart, join Secret, README); null when refused. */
  readBundle: (pool: string) => Promise<JoinablePoolBundle | null>
}

const EMPTY = { items: null, error: null }
const ON_DEMAND_REFRESH_MS = 10_000

function failure(error: unknown): { code: string | null; message: string } {
  if (error instanceof RuntimeRpcCallError) {
    return { code: error.code, message: error.message }
  }
  return { code: null, message: errorMessage(error) }
}

/** Join links, joined workers and joinable pools of one coordinator; owner-only calls. */
export function useWorkerJoin(
  target: RuntimeClientTarget,
  enabled: boolean,
  /** Changes when the fleet snapshot does, so the lists follow joins and removals. */
  revision: string | null
): WorkerJoin {
  const t = useTranslate()
  const [links, setLinks] = useState<WorkerJoinList<JoinLinkSummary>>(EMPTY)
  const [workers, setWorkers] = useState<WorkerJoinList<JoinedWorker>>(EMPTY)
  const [pools, setPools] = useState<WorkerJoinList<JoinablePoolDetails>>(EMPTY)
  const [image, setImage] = useState<WorkerJoin['image']>(null)
  const [tick, setTick] = useState(0)

  useEffect(() => {
    if (!enabled) {
      return
    }
    // Per read: a later target or revision makes this one's answers stale.
    let live = true
    const read = <T, R>(
      method: RpcMethodName,
      pick: (result: R) => T[],
      set: (list: WorkerJoinList<T>) => void
    ): void => {
      void callRuntimeRpc<R>(target, method, {}, { background: true }).then(
        (result) => {
          if (live) {
            set({ items: pick(result), error: null })
          }
        },
        (error: unknown) => {
          if (live) {
            set({ items: null, error: failure(error).message })
          }
        }
      )
    }
    read<JoinLinkSummary, WorkerJoinLinkListResult>(
      WORKER_JOIN_METHODS.linkList,
      (r) => r.links,
      setLinks
    )
    read<JoinedWorker, JoinedWorkerListResult>(
      WORKER_JOIN_METHODS.workerList,
      (r) => r.workers,
      setWorkers
    )
    read<JoinablePoolDetails, JoinablePoolListResult>(
      WORKER_JOIN_METHODS.poolList,
      (r) => {
        setImage({
          workerImage: r.workerImage ?? null,
          workerChart: r.workerChart ?? null,
          coordinatorVersion: r.coordinatorVersion ?? null
        })
        return r.pools
      },
      setPools
    )
    return () => {
      live = false
    }
  }, [enabled, revision, target, tick])

  const reload = useCallback(() => setTick((n) => n + 1), [])
  // On-demand pools change by themselves (pods start, end, queue): re-read while one is shown.
  const hasOnDemand = pools.items?.some((p) => p.pool.mode === 'on-demand') ?? false
  useEffect(() => {
    if (!enabled || !hasOnDemand) {
      return
    }
    return installWindowVisibilityInterval({
      run: () => setTick((n) => n + 1),
      intervalMs: ON_DEMAND_REFRESH_MS,
      slowWhileUnfocused: true
    })
  }, [enabled, hasOnDemand])

  const call = useCallback(
    async <R>(method: RpcMethodName, params: unknown): Promise<{ value: R } | null> => {
      const answer = await callRuntimeRpc<R>(target, method, params).then(
        (value) => ({ value }),
        (error: unknown) => {
          const { code, message } = failure(error)
          toast.error(
            t('fleet.action.failed', 'The coordinator refused: {{reason}}', {
              reason: workerJoinFailureText(t, code, message)
            })
          )
          return null
        }
      )
      reload()
      return answer
    },
    [reload, t, target]
  )

  return useMemo(
    () => ({
      links,
      workers,
      pools,
      image,
      reload,
      createLink: async (request) =>
        (await call<WorkerJoinLinkCreateResult>(WORKER_JOIN_METHODS.linkCreate, request))?.value ??
        null,
      revokeLink: async (id) =>
        (await call<unknown>(WORKER_JOIN_METHODS.linkRevoke, { id })) !== null,
      removeWorker: async (host) =>
        (await call<unknown>(WORKER_JOIN_METHODS.workerRemove, { host })) !== null,
      createPool: async (pool) =>
        (await call<JoinablePoolDetails>(WORKER_JOIN_METHODS.poolCreate, { pool }))?.value ?? null,
      updatePool: async (pool) => {
        const answer = await call<JoinablePoolDetails>(WORKER_JOIN_METHODS.poolUpdate, { pool })
        reload()
        return answer?.value ?? null
      },
      readUpgradeCommand: async (pool) =>
        (await call<JoinablePoolInstallCommand>(WORKER_JOIN_METHODS.poolUpgradeCommand, { pool }))
          ?.value.command ?? null,
      deletePool: async (pool) =>
        (await call<unknown>(WORKER_JOIN_METHODS.poolDelete, { pool })) !== null,
      readInstallCommand: async (pool) =>
        (await call<JoinablePoolInstallCommand>(WORKER_JOIN_METHODS.poolInstallCommand, { pool }))
          ?.value.command ?? null,
      readInstallCommandPreview: async (pool) =>
        (
          await call<JoinablePoolInstallCommand>(WORKER_JOIN_METHODS.poolInstallCommand, {
            pool,
            preview: true
          })
        )?.value.command ?? null,
      readValues: async (pool) =>
        (await call<JoinablePoolValues>(WORKER_JOIN_METHODS.poolValues, { pool }))?.value ?? null,
      readBundle: async (pool) =>
        (await call<JoinablePoolBundle>(WORKER_JOIN_METHODS.poolBundle, { pool }))?.value ?? null
    }),
    [call, image, links, pools, reload, workers]
  )
}
