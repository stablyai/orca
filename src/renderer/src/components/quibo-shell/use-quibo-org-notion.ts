import { useEffect, useEffectEvent, useMemo } from 'react'
import type { QuiboOrgSnapshot, QuiboOrgSummary } from '../../../../shared/quibo/control-room-types'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { useNotionConnection } from '../settings/notion/use-notion-connection'
import { resolveQuiboOrgNotion, type QuiboOrgNotion } from './quibo-org-notion'

export function useQuiboOrgNotion(
  target: RuntimeClientTarget,
  org: QuiboOrgSummary | null,
  snapshot: QuiboOrgSnapshot | null,
  lastSyncedAt: number | null
): QuiboOrgNotion & {
  checking: boolean
  /** Whether Notion is connected could not be read. */
  unknown: boolean
} {
  const { checking, failed, status, reload } = useNotionConnection(
    target,
    org?.stableId ?? undefined
  )
  // Another window or the phone may have changed the connection, or the computer was not ready yet.
  const reloadWhenOutdated = useEffectEvent(() => {
    const outdated = snapshot !== null && snapshot.notionConnected !== status.connected
    if (org?.stableId && !checking && (failed || outdated)) {
      reload()
    }
  })
  useEffect(() => reloadWhenOutdated(), [lastSyncedAt])
  return useMemo(
    () => ({
      ...resolveQuiboOrgNotion(org, status),
      checking,
      unknown: failed || org?.stableId === null
    }),
    [org, status, checking, failed]
  )
}
