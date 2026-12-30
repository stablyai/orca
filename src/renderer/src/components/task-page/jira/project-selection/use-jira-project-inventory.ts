import { useEffect, useState } from 'react'
import type { JiraProject } from '../../../../../../shared/jira/jira-types'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { TaskSourceContext } from '../../../../../../shared/work-items/task-source-context'
import { taskSourceRuntimeTarget } from '@/lib/work-items/task-source-runtime-target'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import {
  jiraListProjectsForTarget,
  jiraStatusForTarget
} from '@/runtime/jira/runtime-jira-project-client'

type JiraProjectInventorySource = RuntimeClientTarget | TaskSourceContext

export function useJiraProjectInventory(source: JiraProjectInventorySource, enabled: boolean) {
  const [inventory, setInventory] = useState<{
    source: JiraProjectInventorySource
    projects: JiraProject[]
    connected: boolean
    error: string | null
  } | null>(null)
  useEffect(() => {
    if (!enabled) {
      return
    }
    let cancelled = false
    const target = source.kind === 'task-source' ? taskSourceRuntimeTarget(source) : source
    void jiraStatusForTarget(target)
      .then(async (status) => ({
        source,
        connected: status.connected,
        projects: status.connected ? await jiraListProjectsForTarget(target, 'all') : [],
        error: null
      }))
      .then((next) => {
        if (!cancelled) {
          setInventory(next)
        }
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setInventory({
            source,
            connected: false,
            projects: [],
            error: readIpcErrorDetail(error) ?? String(error)
          })
        }
      })
    return () => {
      cancelled = true
    }
  }, [source, enabled])
  const current = inventory?.source === source ? inventory : null
  return {
    projects: current?.projects ?? [],
    connected: current?.connected ?? false,
    error: current?.error ?? null,
    loading: enabled && current === null
  }
}
