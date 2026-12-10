import { useSyncExternalStore } from 'react'
import { useAppStore } from '@/store/index'
import { parseExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import {
  allowAutomaticTrackerReadsForHost,
  subscribePRAutoRefreshCadence
} from '../../../../../shared/source-control/hosted-review/review-refresh-policy'

export function useAutomaticTrackerReadsForHost(host: string | null): boolean {
  const privacyModeEnabled = useAppStore((state) => state.settings?.privacyModeEnabled)
  return useSyncExternalStore(subscribePRAutoRefreshCadence, () =>
    allowAutomaticTrackerReadsForHost({ privacyModeEnabled }, host)
  )
}

export function useAutomaticTrackerReads(executionHostId?: string | null): boolean {
  const host = parseExecutionHostId(executionHostId ?? null)
  return useAutomaticTrackerReadsForHost(host?.kind === 'runtime' ? host.environmentId : null)
}
