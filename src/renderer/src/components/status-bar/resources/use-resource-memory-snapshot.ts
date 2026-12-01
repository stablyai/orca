import { useEffect, useState } from 'react'
import { useAppStore } from '../../../store/index'
import {
  createMemorySnapshotController,
  type MemorySnapshotLoadState
} from './resource-memory-snapshot-state'

export function useResourceMemorySnapshot(active: boolean): {
  refresh: () => Promise<void>
  retry: () => Promise<void>
  loadState: MemorySnapshotLoadState
} {
  const [loadState, setLoadState] = useState<MemorySnapshotLoadState>('loading')
  const [controller] = useState(() =>
    createMemorySnapshotController({
      fetchSnapshot: () => window.api.memory.getSnapshot({ resourceManagerView: true }),
      onUpdate: ({ snapshot, error, loadState: nextLoadState }) => {
        useAppStore.setState({ memorySnapshot: snapshot, memorySnapshotError: error })
        setLoadState(nextLoadState)
      }
    })
  )
  useEffect(() => {
    if (!active) {
      controller.deactivate()
      return
    }
    controller.activate()
    void controller.refresh()
    const timer = window.setInterval(() => {
      void controller.refresh()
    }, 2_000)
    return () => {
      controller.deactivate()
      window.clearInterval(timer)
    }
  }, [active, controller])
  return {
    refresh: controller.refresh,
    retry: controller.retry,
    loadState
  }
}
