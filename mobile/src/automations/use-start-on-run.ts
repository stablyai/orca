import { useEffect, useRef, useState } from 'react'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { automationRunRead } from './automation-operations'
import type { MobileAutomationRow, MobileAutomationRun } from './automation-reply-schema'
import { automationRunScope, type AutomationRunScope } from './use-automation-runs'

/** Opened on one run: once its automation is listed, reads that run and shows it. A run the host no
 *  longer has, a failed read, or an old host that ignores `runId` opens the automation instead. A
 *  cached list can list the automation before the screen has its client, so the read waits for it. */
export function useStartOnRun(
  client: RpcClient | null,
  runId: string | undefined,
  openRun: (run: MobileAutomationRun, scope: AutomationRunScope) => void,
  openDetail: (row: MobileAutomationRow) => void
) {
  const [reading, setReading] = useState(runId !== undefined)
  const waiting = useRef<MobileAutomationRow | null>(null)
  function read(from: RpcClient, row: MobileAutomationRow, id: string) {
    const scope = automationRunScope(row)
    void automationRunRead
      .request(from, { ...scope, runId: id, limit: 1 })
      .then((reply) => automationRunRead.interpret(reply).run)
      .catch(() => undefined)
      .then((run) => {
        setReading(false)
        if (run?.id === id) {
          openRun(run, scope)
        } else {
          openDetail(row)
        }
      })
  }
  useEffect(() => {
    const row = waiting.current
    if (row && client && runId) {
      waiting.current = null
      read(client, row, runId)
    }
  })
  function open(row: MobileAutomationRow) {
    if (!runId) {
      setReading(false)
      openDetail(row)
    } else if (client) {
      read(client, row, runId)
    } else {
      waiting.current = row
    }
  }
  return { reading, open }
}
