import { useEffect, useMemo, useState } from 'react'
import type { AiVaultSession } from '#shared/ai-vault/contracts/ai-vault-types'
import { toRuntimeExecutionHostId } from '#shared/execution-host/execution-host'

export function useConversationMentions(query: string | null, environmentId?: string) {
  const enabled = query !== null
  const [history, setHistory] = useState<{
    host?: string
    rows: AiVaultSession[]
    failed: boolean
  }>()
  useEffect(() => {
    if (!enabled || !window.api?.aiVault?.listSessions) {
      return
    }
    let active = true
    const timer = window.setTimeout(() => {
      void window.api.aiVault
        .listSessions({
          unlimited: true,
          includeArchived: true,
          includeAntigravityIdeSessions: true,
          background: true,
          executionHostScope: environmentId ? toRuntimeExecutionHostId(environmentId) : 'all'
        })
        .then((result) => {
          if (active) {
            setHistory({ host: environmentId, rows: result.sessions, failed: false })
          }
        })
        .catch(() => {
          if (active) {
            setHistory({ host: environmentId, rows: [], failed: true })
          }
        })
    }, 150)
    return () => {
      active = false
      window.clearTimeout(timer)
    }
  }, [enabled, environmentId])
  return useMemo(() => {
    const rows = new Map<string, AiVaultSession>()
    if (query === null || !window.api?.aiVault?.listSessions) {
      return { rows, loading: false, failed: false }
    }
    if (!history || history.host !== environmentId) {
      return { rows, loading: true, failed: false }
    }
    const needle = query.toLocaleLowerCase().normalize()
    const matches = history.rows.filter(
      (s) =>
        s.title &&
        s.title.toLocaleLowerCase().normalize().includes(needle) &&
        (!environmentId || s.executionHostId === toRuntimeExecutionHostId(environmentId))
    )
    matches.sort(
      (a, b) =>
        Number(b.title.toLocaleLowerCase() === needle) -
          Number(a.title.toLocaleLowerCase() === needle) ||
        (b.updatedAt ?? b.modifiedAt).localeCompare(a.updatedAt ?? a.modifiedAt)
    )
    for (const row of matches.slice(0, 10)) {
      rows.set(['\0conversation', row.executionHostId, row.id].join(':'), row)
    }
    return { rows, loading: false, failed: history.failed }
  }, [query, history, environmentId])
}
