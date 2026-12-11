// Orca Cloud MCP servers (P2) for Settings: the team's servers and yours, and the calls that change them.
// Header values typed here go straight to main and are never kept in state; reads carry names only.
import { useCallback, useEffect, useState } from 'react'
import type {
  CloudMcpServerListResponse,
  OrcaCloudMcpPublish,
  OrcaCloudMcpResult
} from '../../../../../../shared/hosted-sandbox/cloud-mcp-server-api'
import type { OrcaCloudEnvironmentError } from '../../../../../../shared/hosted-sandbox/hosted-environment-api'
import type { CloudMcpServerUpdateInput } from '../../../../../../shared/hosted-sandbox/cloud-mcp-server-wire'

/**
 * `off`: no Orca Cloud in this build, or its MCP servers aren't on for this account (the list answers
 * not_found); the views then render nothing, and Settings stays as it was.
 */
export type OrcaCloudMcpState =
  | { state: 'loading' }
  | { state: 'off' }
  | { state: 'failed'; error: OrcaCloudEnvironmentError }
  | { state: 'ready'; list: CloudMcpServerListResponse }

export type OrcaCloudMcp = {
  current: OrcaCloudMcpState
  reload: () => void
  publish: (
    localServerId: string,
    to: OrcaCloudMcpPublish
  ) => Promise<OrcaCloudEnvironmentError | null>
  update: (
    id: string,
    patch: CloudMcpServerUpdateInput
  ) => Promise<OrcaCloudEnvironmentError | null>
  remove: (id: string) => Promise<OrcaCloudEnvironmentError | null>
  signOut: (id: string) => Promise<OrcaCloudEnvironmentError | null>
}

export function useOrcaCloudMcp(): OrcaCloudMcp {
  const api = window.api?.orcaCloudMcp
  const [current, setCurrent] = useState<OrcaCloudMcpState>({ state: 'loading' })
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    if (!api) {
      setCurrent({ state: 'off' })
      return
    }
    let disposed = false
    void (async () => {
      const available = await api.isAvailable().catch(() => false)
      const answer = available ? await api.list().catch(() => null) : null
      if (disposed) {
        return
      }
      if (!available || (answer && !answer.ok && answer.error.code === 'not_found')) {
        setCurrent({ state: 'off' })
      } else if (!answer || !answer.ok) {
        setCurrent({
          state: 'failed',
          error: answer?.ok === false ? answer.error : { code: 'unavailable', message: '' }
        })
      } else {
        setCurrent({ state: 'ready', list: answer.data })
      }
    })()
    return () => {
      disposed = true
    }
  }, [api, attempt])
  const reload = useCallback(() => setAttempt((value) => value + 1), [])
  const after = useCallback(
    async (call: Promise<OrcaCloudMcpResult<unknown>> | undefined) => {
      const answer = await call?.catch(() => null)
      reload()
      if (!answer) {
        return { code: 'unavailable', message: '' }
      }
      return answer.ok ? null : answer.error
    },
    [reload]
  )
  return {
    current,
    reload,
    publish: (localServerId, to) => after(api?.publish(localServerId, to)),
    update: (id, patch) => after(api?.update(id, patch)),
    remove: (id) => after(api?.remove(id)),
    signOut: (id) => after(api?.signOut(id))
  }
}
