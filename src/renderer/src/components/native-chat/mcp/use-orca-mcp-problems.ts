import { useEffect, useState } from 'react'
import type { BotToolProblem } from '../../../../../shared/bot-tools'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { newMcpProblemsRequestId } from '../../../../../shared/agent-session/view/agent-session-mcp-server-presentation'
import {
  cancelMcpServerProblems,
  readMcpServerProblems
} from '@/runtime/mcp-servers/mcp-servers-client'
import { useStableMcpTarget } from '@/components/settings/mcp-servers/use-mcp-servers'

const NONE: Readonly<Record<string, BotToolProblem>> = {}

/**
 * The problems of an at-rest chat's Orca servers (`ids`, a comma-joined key; none when empty) by
 * server id, from the check Settings runs over just those; re-runs on `refreshKey` (re-opening
 * `/mcp`, Retry, or Settings changes) and cancels when the tray closes or the agent starts.
 */
export function useOrcaMcpProblems(
  target: RuntimeClientTarget,
  agent: string,
  ids: string,
  refreshKey: unknown = 0
): { problems: Readonly<Record<string, BotToolProblem>>; checking: boolean } {
  const host = useStableMcpTarget(target)
  const [problems, setProblems] = useState(NONE)
  const [checking, setChecking] = useState(false)
  useEffect(() => {
    setProblems(NONE)
    if (!ids) {
      setChecking(false)
      return undefined
    }
    let live = true
    setChecking(true)
    const requestId = newMcpProblemsRequestId()
    void readMcpServerProblems(host, { agent, ids: ids.split(','), requestId })
      .then(
        (found) => {
          if (live) {
            setProblems(found)
          }
        },
        // A check that can't run leaves the rows as the host listed them.
        () => undefined
      )
      .finally(() => {
        if (live) {
          setChecking(false)
        }
      })
    return () => {
      live = false
      setChecking(false)
      cancelMcpServerProblems(host, requestId)
    }
  }, [agent, ids, host, refreshKey])
  return { problems, checking }
}
