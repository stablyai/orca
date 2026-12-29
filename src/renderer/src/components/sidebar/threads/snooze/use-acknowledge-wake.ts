import { useEffect, useRef } from 'react'
import { selectWorktreeCreationSurfaceShown } from '@/lib/workspace/creation/worktree-creation-surface'
import { useAppStoreFieldsWhen } from '@/store/use-app-store-keys'
import { useWindowActive } from '@/lib/window-activity/use-window-active'
import { useFrontThreadKey } from '../use-front-thread-key'
import type { useThreadHistory } from '../thread-history'

export function useAcknowledgeWake(
  profile: string | null,
  enabled: boolean,
  history: ReturnType<typeof useThreadHistory>
): void {
  const active = useWindowActive(enabled && history.hasWoke)
  const covered = useAppStoreFieldsWhen(
    active,
    ['activeView', 'activePendingCreationId', 'pendingWorktreeCreations', 'startPages'],
    selectWorktreeCreationSurfaceShown,
    false
  )
  const frontKey = useFrontThreadKey(active && !covered, () => undefined)
  const frontRecord = frontKey ? history.records.get(frontKey) : undefined
  const wakeId =
    frontRecord?.wokeAt !== undefined &&
    !frontRecord.pendingClose &&
    history.canEdit(frontRecord.key)
      ? JSON.stringify([profile, frontRecord.key, frontRecord.snoozeChangedAt])
      : undefined
  const acknowledged = useRef<string | undefined>(undefined)
  useEffect(() => {
    if (wakeId && frontKey && acknowledged.current !== wakeId) {
      acknowledged.current = wakeId
      history.seeWoke(frontKey)
    }
  }, [wakeId, frontKey, history])
}
