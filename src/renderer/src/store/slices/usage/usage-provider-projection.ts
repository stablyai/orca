import type { UsageApi, UsageData } from './usage-provider-slice-contract'
import type { UsageProviderTypes, UsageSnapshot } from './usage-provider-types'

export type ProjectionIntent = 0 | 1 | 2

export type ProjectionOperation = {
  /** The Stats host view this operation serves; once it is no longer shown, the operation neither writes nor runs queued intents. */
  view: number
  intent: ProjectionIntent
  generation: number
  phase: 'reading' | 'refreshing' | 'projecting'
  disconnected: boolean
}

type SideProjection = {
  operation: ProjectionOperation
  generation: number
  promise: Promise<unknown>
}

type ProjectionConfig<T extends UsageProviderTypes<string, string, UsageSnapshot>> = {
  shownView: () => number
  read: () => UsageData<T>
  update: (view: number, patch: Partial<UsageData<T>>) => void
  getOperation: () => ProjectionOperation | null
  getPending: () => ProjectionIntent | null
  hasCachedData: (state: T['snapshot']['scanState']) => boolean
}

export function createUsageProviderProjection<
  T extends UsageProviderTypes<string, string, UsageSnapshot>
>(config: ProjectionConfig<T>) {
  const { shownView, read, update, getOperation, getPending, hasCachedData } = config
  let readSeq = 0
  let lastWrittenSeq = 0
  let selecting: SideProjection | null = null

  const ended = (op: ProjectionOperation): boolean =>
    op.disconnected || op.view !== shownView() || getOperation() !== op
  const sideActive = (op: ProjectionOperation, generation: number): boolean =>
    !ended(op) && op.generation === generation && op.phase === 'refreshing'

  const project = async (
    api: UsageApi<T>,
    current: ProjectionOperation,
    beforeRefresh: boolean,
    sideGeneration?: number
  ): Promise<T['snapshot']['scanState'] | undefined> => {
    while (sideGeneration === undefined ? !ended(current) : sideActive(current, sideGeneration)) {
      const { scope, range } = read()
      const seq = ++readSeq
      const snapshot = await api.getSnapshot(
        { scope, range, limit: 10 },
        current.intent === 0 ? 'recovery' : undefined
      )
      if (sideGeneration !== undefined) {
        if (current.disconnected || current.view !== shownView()) {
          return
        }
        if (current.generation !== sideGeneration) {
          return
        }
      } else if (ended(current)) {
        return
      }
      if (scope !== read().scope || range !== read().range) {
        if (sideGeneration !== undefined && !sideActive(current, sideGeneration)) {
          return
        }
        continue
      }
      const pending = getPending()
      const loading = pending === 2 || (current.intent === 2 && current.phase !== 'projecting')
      if (sideGeneration !== undefined) {
        const writeData = seq > lastWrittenSeq
        const writeLifecycle = sideActive(current, sideGeneration)
        if (writeData || writeLifecycle) {
          const { scanState, ...data } = snapshot
          const patch: Partial<UsageData<T>> = writeData ? data : {}
          if (writeLifecycle) {
            patch.scanState = loading ? { ...scanState, isScanning: true } : scanState
          }
          update(current.view, patch)
        }
        if (writeData) {
          lastWrittenSeq = seq
        }
        return snapshot.scanState
      }
      if (
        beforeRefresh &&
        current.intent > 0 &&
        snapshot.scanState.lastScanCompletedAt === null &&
        !hasCachedData(snapshot.scanState)
      ) {
        update(current.view, {
          scanState: { ...snapshot.scanState, isScanning: true, lastScanError: null }
        })
      } else {
        update(current.view, {
          ...snapshot,
          scanState: loading ? { ...snapshot.scanState, isScanning: true } : snapshot.scanState
        })
        lastWrittenSeq = seq
      }
      return snapshot.scanState
    }
    return undefined
  }

  const ensureSideProjection = (current: ProjectionOperation, api: UsageApi<T>): void => {
    if (current.phase !== 'refreshing') {
      return
    }
    const generation = current.generation
    if (selecting?.operation === current && selecting.generation === generation) {
      return
    }
    const record: SideProjection = { operation: current, generation, promise: Promise.resolve() }
    record.promise = project(api, current, false, generation)
      .catch(console.error)
      .finally(() => {
        if (selecting === record) {
          selecting = null
        }
      })
    selecting = record
  }

  return { ended, project, ensureSideProjection }
}
