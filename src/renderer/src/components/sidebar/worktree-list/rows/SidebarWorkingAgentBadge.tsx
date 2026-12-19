import { useContext, type JSX } from 'react'
import { AgentWorkingSpinner } from '@/components/agent/status/AgentWorkingSpinner'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import {
  selectSidebarWorkingAgentCounts,
  SidebarWorkingAgentDefaultHost,
  workingAgentCountFields
} from './sidebar-working-agent-counts'

export function SidebarWorkingAgentBadge({
  projectKey,
  hostId
}: {
  projectKey?: string
  hostId?: ExecutionHostId
}): JSX.Element | null {
  const t = useTranslate()
  const defaultHostId = useContext(SidebarWorkingAgentDefaultHost)
  const count = useAppStoreFields(workingAgentCountFields, (state) => {
    const counts = selectSidebarWorkingAgentCounts(state, defaultHostId)
    if (projectKey === undefined) {
      return hostId ? (counts.byHost.get(hostId) ?? 0) : 0
    }
    return (
      (hostId
        ? counts.byProjectAndHost.get(projectKey)?.get(hostId)
        : counts.byProject.get(projectKey)) ?? 0
    )
  })
  if (count === 0) {
    return null
  }
  return (
    <span
      className="inline-grid shrink-0 place-items-center text-3xs font-medium leading-none text-agent-working-text tabular-nums"
      role="img"
      aria-label={t('sidebar.windowMarker.aggregateWorking', '{{count}} working', { count })}
      data-sidebar-working-agent-count={count}
    >
      <AgentWorkingSpinner
        size={Math.max(16, String(count).length * 6 + 8)}
        className="col-start-1 row-start-1"
      />
      <span className="col-start-1 row-start-1" aria-hidden="true">
        {count}
      </span>
    </span>
  )
}
