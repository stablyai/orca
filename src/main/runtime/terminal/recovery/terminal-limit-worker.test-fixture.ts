import { expect, onTestFinished } from 'vitest'
import type { OrcaRuntimeService } from '../../orca-runtime'
import { createRootDispatch } from '../../orchestration/db/root-dispatch-test-fixture'
import { TerminalWorkerTurnStops } from '../../orchestration/workers/turn-stops/terminal-worker-turn-stops'
import { unrefTimer } from '../../construction/orca-runtime-terminal-worker-restart-resume'
import { OrchestrationDb } from '../../orchestration/db/orchestration-db'
import type { TerminalUsageLimit } from './terminal-usage-limit'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'

export function limitWorker(runtime: OrcaRuntimeService, paneKey: string) {
  const db = new OrchestrationDb(':memory:')
  runtime.setOrchestrationDb(db)
  onTestFinished(() => db.close())
  const run = db.createRun({
    objective: 'work',
    coordinatorHandle: 'term_coord',
    coordinatorPaneKey: 'tab:coord'
  })
  const assign = () =>
    createRootDispatch(
      db,
      db.createTask({ spec: 'read', runId: run.id }).id,
      'term_worker',
      paneKey
    )
  const dispatch = assign()
  const mail = () => db.getUnreadRunMailbox(run.id, 10, ['escalation'])
  return {
    paneRestartDispatchId: (key: string) => runtime.paneRestartDispatchId(key),
    capturePaneRestartWorker: runtime.capturePaneRestartWorker.bind(runtime),
    async waiting(trigger: TerminalUsageLimit, row: AgentStatusIpcPayload, reassign: boolean) {
      const stops = new TerminalWorkerTurnStops({
        getDb: () => db,
        getHandle: () => 'term_worker',
        getProcessIncarnation: () => 'pty:inc',
        readHookRow: () => row,
        setTimer: unrefTimer,
        isWaitingForMail: () => false,
        awaitLimitSwitch: (key, at) => trigger.awaitLimitSwitch(key, at),
        classifyLimit: (status, now) => trigger.classifyLimit(status, now),
        readScreen: async () => {
          throw new Error('disconnected')
        },
        takeOpenApproval: async () => null,
        markApprovalReported: () => {},
        notify: () => {}
      })
      await stops.reportRestingPane(paneKey)
      await stops.reportRestingPane(paneKey)
      expect(mail()).toHaveLength(1)
      expect(mail()[0].body).toContain('terminal is not connected yet')
      expect(mail()[0].body).not.toContain('worker-stop')
      if (reassign) {
        db.completeDispatch(dispatch.id)
        assign()
      }
    },
    check(continued: boolean) {
      expect(mail()).toHaveLength(continued ? 1 : 2)
      expect(
        mail()
          .filter((m) => m.body.includes('worker-stop'))
          .map((m) => JSON.parse(m.payload ?? '{}').dispatchId)
      ).toEqual(continued ? [] : [dispatch.id])
    }
  }
}
