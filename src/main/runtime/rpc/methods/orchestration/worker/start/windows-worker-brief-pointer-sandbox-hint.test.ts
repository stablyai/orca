import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentPermissionChoice } from '../../../../../../../shared/agent-launch/permissions/tui-agent-permission-choice'
import * as appEnvironment from '../../../../../../../shared/app-lifecycle/app-environment'
import { windowsSandboxCliEscalationRule } from '../../../../../../../shared/cli/windows-sandbox-cli-escalation'
import { OrcaRuntimeService } from '../../../../../orca-runtime'
import { OrchestrationDb } from '../../../../../orchestration/db/orchestration-db'
import { deliverWorkerDispatchPreamble } from './readiness/deliver-worker-dispatch-preamble'

function makeWindowsStore(agentPermissionDefault?: AgentPermissionChoice) {
  return { getSettings: () => (agentPermissionDefault ? { agentPermissionDefault } : {}) }
}

describe('Windows worker brief pointer sandbox hint (STA-22777)', () => {
  const openDbs: OrchestrationDb[] = []

  afterEach(() => {
    vi.restoreAllMocks()
    while (openDbs.length > 0) {
      openDbs.pop()?.close()
    }
  })

  it.each([
    { permission: 'ask', hinted: true },
    { permission: 'full-access', hinted: false }
  ] as const)(
    'pastes the Windows Codex pointer (sandbox hint: $hinted) for $permission',
    async ({ permission, hinted }) => {
      vi.spyOn(appEnvironment, 'hasAppEnvironment').mockReturnValue(true)
      vi.spyOn(appEnvironment, 'getAppEnvironment').mockReturnValue({
        ...appEnvironment.getAppEnvironment(),
        isPackaged: () => true
      })

      const db = new OrchestrationDb(':memory:')
      openDbs.push(db)
      const run = db.createRun({
        objective: 'Paste hint test',
        coordinatorHandle: 'term_coord',
        coordinatorPaneKey: 'tab_c:leaf_c'
      })
      const { task, dispatch } = db.createStartingWorkerDispatch({
        creator: { kind: 'terminal', handle: 'term_coord', paneKey: 'tab_c:leaf_c' },
        maxDepth: 4,
        taskSpec: 'Sandboxed paste task',
        taskRunId: run.id,
        startOptions: { agent: 'codex' },
        runtimeEpoch: 'epoch_1'
      })
      db.prepareStartingWorkerAuthority({
        dispatchId: dispatch.id,
        handle: 'term_worker',
        paneKey: 'tab_w:leaf_w',
        processIncarnation: 'inc_1',
        worktreeId: 'repo_1::C:\\Users\\alice\\repo',
        effects: [],
        setupState: 'not_applicable',
        terminalOwnership: 'created'
      })

      const runtime = new OrcaRuntimeService(null)
      vi.spyOn(runtime, 'requireStore').mockReturnValue(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture supplies only the store methods read by brief pointer delivery.
        makeWindowsStore(permission) as unknown as ReturnType<OrcaRuntimeService['requireStore']>
      )
      runtime.setOrchestrationDb(db)
      const sent: string[] = []
      vi.spyOn(runtime, 'sendTerminalAgentPrompt').mockImplementation(async (handle, prompt) => {
        sent.push(prompt)
        return { handle, accepted: true, bytesWritten: prompt.length }
      })
      vi.spyOn(runtime, 'getTerminalOrchestrationCliTarget').mockReturnValue({
        cliCommand: 'orca',
        runsOnNativeWindows: true,
        runsInAntigravity: false,
        agent: 'codex'
      })

      await deliverWorkerDispatchPreamble({
        runtime,
        db,
        structuredSession: null,
        terminalHandle: 'term_worker',
        dispatchId: dispatch.id,
        dispatchDepth: dispatch.depth,
        runId: run.id,
        taskId: task.id,
        taskSpec: task.spec,
        coordinatorHandle: 'term_coord',
        devMode: false,
        requestId: `req_win_codex_${permission}`,
        launchedAgent: 'codex'
      })
      const pointer = `You are a worker started by Orca, the multi-agent IDE you are running in. Get your task from Orca by running \`orca orchestration brief --dispatch ${dispatch.id}\`, then follow it.`
      expect(sent).toEqual([
        hinted ? `${pointer} ${windowsSandboxCliEscalationRule('orca', 'worker_done')}` : pointer
      ])
    }
  )
})
