import { useState } from 'react'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { automationRunRead } from './automation-operations'
import type { MobileAutomationRow, MobileAutomationRun } from './automation-reply-schema'
import { automationRunScope, type AutomationRunScope } from './use-automation-runs'

/** Opened on one run: once its automation is listed, reads that run and shows it. A run the host no
 *  longer has, a failed read, or an old host that ignores `runId` opens the automation instead. */
export function useStartOnRun(
  client: RpcClient | null,
  runId: string | undefined,
  openRun: (run: MobileAutomationRun, scope: AutomationRunScope) => void,
  openDetail: (row: MobileAutomationRow) => void
) {
  const [reading, setReading] = useState(runId !== undefined)
  function open(row: MobileAutomationRow) {
    if (!runId || !client) {
      setReading(false)
      openDetail(row)
      return
    }
    const scope = automationRunScope(row)
    void automationRunRead
      .request(client, { ...scope, runId, limit: 1 })
      .then((reply) => automationRunRead.interpret(reply).run)
      .catch(() => undefined)
      .then((run) => {
        setReading(false)
        if (run?.id === runId) {
          openRun(run, scope)
        } else {
          openDetail(row)
        }
      })
  }
  return { reading, open }
}
