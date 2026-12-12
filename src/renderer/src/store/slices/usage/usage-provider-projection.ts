import type { UsageApi, UsageProviderConfig } from './usage-provider-slice-contract'
import type { createUsageProviderHostWrites } from './usage-provider-host-writes'
import type { UsageSnapshot, UsageProviderTypes } from './usage-provider-types'

export type UsageProjection = {
  view: number
  intent: 0 | 1 | 2
  projectSelection?: () => Promise<void>
}

export function createUsageProjection<T extends UsageProviderTypes<string, string, UsageSnapshot>>(
  api: UsageApi<T>,
  config: Pick<
    UsageProviderConfig<string, string, T>,
    'name' | 'hasCachedData' | 'publishesScanPreview'
  >,
  { read, update, updateFailure }: ReturnType<typeof createUsageProviderHostWrites<T>>,
  current: UsageProjection,
  {
    ended,
    forcePending,
    clearUsage
  }: {
    ended: () => boolean
    forcePending: () => boolean
    clearUsage: (view: number, state: T['snapshot']['scanState']) => void
  }
) {
  const project = async (
    beforeRefresh: boolean,
    active = () => true
  ): Promise<T['snapshot']['scanState'] | undefined> => {
    while (!ended()) {
      const { scope, range } = read()
      const snapshot = await api.getSnapshot(
        { scope, range, limit: 10 },
        current.intent === 0 ? 'recovery' : undefined
      )
      if (ended() || !active()) {
        return
      }
      if (!snapshot.scanState.enabled) {
        clearUsage(current.view, snapshot.scanState)
        return snapshot.scanState
      }
      if (scope !== read().scope || range !== read().range) {
        continue
      }
      const loading = forcePending() || (beforeRefresh && current.intent === 2)
      if (
        beforeRefresh &&
        current.intent > 0 &&
        snapshot.scanState.lastScanCompletedAt === null &&
        !config.hasCachedData(snapshot.scanState)
      ) {
        update(current.view, {
          scanState: { ...snapshot.scanState, isScanning: true, lastScanError: null }
        })
      } else {
        update(current.view, {
          ...snapshot,
          scanState: loading ? { ...snapshot.scanState, isScanning: true } : snapshot.scanState
        })
      }
      return snapshot.scanState
    }
    return undefined
  }
  const joinScan = async () => {
    let selection = 0
    const preview = async () => {
      const request = ++selection
      const active = () => request === selection && current.projectSelection === preview && !ended()
      try {
        const projected = await project(false, active)
        if (projected && active()) {
          updateFailure(current.view, { read: false })
        }
      } catch (error) {
        if (active()) {
          updateFailure(current.view, { read: true })
          console.error(`Failed to read ${config.name} usage:`, error)
        }
      }
    }
    current.projectSelection = preview
    try {
      await api.refresh({ force: false })
    } finally {
      current.projectSelection = undefined
    }
  }
  const projectUntilIdle = async () => {
    let latest = await project(false)
    let joins = 0
    while (
      config.publishesScanPreview &&
      latest?.enabled &&
      latest.isScanning &&
      !forcePending() &&
      !ended()
    ) {
      // One preview and one completion per scan. Older hosts can return a cached state immediately.
      if (joins === 2) {
        throw new Error('Usage scan did not finish after its preview.')
      }
      const startedAt = latest.lastScanStartedAt
      await joinScan()
      latest = await project(false)
      joins = latest?.lastScanStartedAt === startedAt ? joins + 1 : 0
    }
    return latest
  }
  return { projectBeforeRefresh: () => project(true), projectUntilIdle }
}
