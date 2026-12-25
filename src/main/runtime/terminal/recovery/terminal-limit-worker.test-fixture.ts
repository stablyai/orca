import { expect, onTestFinished, vi } from 'vitest'
import type {
  AutomaticSwitchAdapter,
  AutomaticSwitchTerminalPane
} from '../../../providers/accounts/automatic-switch-adapter'
import type { OrcaRuntimeService } from '../../orca-runtime'
import { createRootDispatch } from '../../orchestration/db/root-dispatch-test-fixture'
import { TerminalWorkerTurnStops } from '../../orchestration/workers/turn-stops/terminal-worker-turn-stops'
import { unrefTimer } from '../../construction/orca-runtime-terminal-worker-restart-resume'
import { OrchestrationDb } from '../../orchestration/db/orchestration-db'
import type { TerminalUsageLimit } from './terminal-usage-limit'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'

export function limitWorker(runtime: OrcaRuntimeService, paneKey: string, activity: string) {
  if (['idle', 'child', 'new turn'].includes(activity)) {
    return
  }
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
    enabled: true,
    paneRestartDispatchId: (key: string) => runtime.paneRestartDispatchId(key),
    capturePaneRestartWorker: runtime.capturePaneRestartWorker.bind(runtime),
    prepare(adapter: AutomaticSwitchAdapter, pane: AutomaticSwitchTerminalPane) {
      if (activity === 'unknown') {
        vi.spyOn(adapter.terminal!, 'paneForKey').mockReturnValue(pane)
        vi.spyOn(adapter.terminal!, 'paneAccount').mockReturnValueOnce(undefined)
      }
      if (activity === 'no account') {
        vi.mocked(adapter.switch).mockImplementation(async ({ cuts }) => ({
          reasons: [{ cut: cuts[0], reason: 'no-other-account' }]
        }))
      }
    },
    async waiting(trigger: TerminalUsageLimit, row: AgentStatusIpcPayload) {
      const stops = () =>
        new TerminalWorkerTurnStops({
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
      if (activity === 'reported') {
        await stops().reportRestingPane(paneKey, true)
      }
      await stops().reportRestingPane(paneKey)
      await stops().reportRestingPane(paneKey)
      expect(mail()).toHaveLength(1)
      expect(mail()[0].body).toContain(
        activity === 'reported' ? 'has not scheduled' : 'may continue by itself later'
      )
      if (activity === 'worker') {
        expect(mail()[0].body).toContain(
          'could not switch it now (the limit resets at 2026-12-08T19:00:00.000Z).'
        )
      }
      expect(mail()[0].body).toContain('worker-stop')
      if (activity === 'reassigned' || activity === 'finished') {
        db.completeDispatch(dispatch.id)
      }
      if (activity === 'reassigned') {
        assign()
      }
      if (activity === 'disabled') {
        this.enabled = false
      }
    },
    check() {
      expect(mail()).toHaveLength(1)
    }
  }
}
