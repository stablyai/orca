import { describe, expect, it, vi } from 'vitest'
import {
  AGENT_PROMPT_BRACKETED_PASTE_END,
  AGENT_PROMPT_BRACKETED_PASTE_START
} from '../../../../../../../../shared/agent-launch/startup/agent-prompt-injection'
import { OrchestrationDb } from '../../../../../../orchestration/db/orchestration-db'
import { startHeldPromptPane } from '../../../../../../terminal/input/held-agent-prompt-pane.test-support'
import { createWorkerLaunchReceipt } from '../launch/worker-launch-preferences'
import { EXISTING_WORKTREE_SETUP } from '../placement/worker-start-agent-placement'
import { deliverAndSettleWorkerStartReadiness } from './worker-start-readiness-settlement'

const screen = (content: string): string => `\x1b[2J\x1b[HCursor Agent\r\n${content}`
const STARTED_AT = 1_767_225_600_000

describe('Cursor worker brief submission', () => {
  it.each(['held', 'submitted', 'preexisting'] as const)(
    'keeps a %s brief distinct from an observed worker start',
    async (state) => {
      let chip = '[Pasted text #1 +10 lines]'
      const pane = await startHeldPromptPane({
        agent: 'cursor',
        idleScreen: screen(state === 'preexisting' ? `→ ${chip}` : '→ '),
        afterPaste: (bytes) => {
          const start = bytes.indexOf(AGENT_PROMPT_BRACKETED_PASTE_START)
          const end = bytes.indexOf(AGENT_PROMPT_BRACKETED_PASTE_END)
          const paste = bytes.slice(start + AGENT_PROMPT_BRACKETED_PASTE_START.length, end)
          chip = `[Pasted text #1 +${paste.replace(/\r\n?/g, '\n').split('\n').length - 1} lines]`
          return screen(`→ ${chip}`)
        },
        onEnter: () => (state === 'submitted' ? screen(`→ ${chip}\r\nWorking…\r\n→ `) : undefined)
      })
      const db = new OrchestrationDb(':memory:')
      const { runtime, handle } = pane
      try {
        vi.useFakeTimers({ now: STARTED_AT, toFake: ['Date'] })
        runtime.setOrchestrationDb(db)
        vi.spyOn(runtime, 'getTerminalOrchestrationCliTarget').mockReturnValue({
          cliCommand: 'orca',
          agent: 'cursor',
          runsOnNativeWindows: false
        })
        vi.spyOn(runtime, 'reportUnconfirmedWorkerStart').mockResolvedValue(undefined)
        const run = db.createRun({
          objective: 'Review a small change',
          coordinatorHandle: 'term_coord',
          coordinatorPaneKey: 'tab_c:leaf_c'
        })
        const { task, dispatch } = db.createStartingWorkerDispatch({
          creator: { kind: 'terminal', handle: 'term_coord', paneKey: 'tab_c:leaf_c' },
          maxDepth: 4,
          taskSpec: 'Review the changes.\nReport the result.',
          taskRunId: run.id,
          startOptions: { agent: 'cursor' },
          runtimeEpoch: 'epoch_1'
        })
        db.prepareStartingWorkerAuthority({
          dispatchId: dispatch.id,
          handle,
          paneKey: 'tab_w:leaf_w',
          processIncarnation: runtime.getTerminalPromptRequestBinding(handle).processIncarnation,
          worktreeId: 'wt-cursor',
          effects: [],
          setupState: 'not_applicable',
          terminalOwnership: 'external'
        })

        const receipt = await deliverAndSettleWorkerStartReadiness({
          runtime,
          db,
          run,
          task,
          dispatchId: dispatch.id,
          dispatchDepth: dispatch.depth,
          structuredSession: null,
          terminalHandle: handle,
          coordinatorHandle: 'term_coord',
          devMode: false,
          requestId: 'cursor-brief',
          agent: 'cursor',
          launchedAgent: null,
          setupReceipt: EXISTING_WORKTREE_SETUP,
          launchReceipt: createWorkerLaunchReceipt({ agent: 'cursor' }),
          mode: { mode: 'terminal', preferred: 'terminal', reason: 'requested', detail: '' },
          timeoutMs: 30_000,
          readinessDeadline: STARTED_AT + 30_000,
          effects: [],
          terminalRevealWarning: undefined,
          onStage: () => {}
        })

        expect(receipt).toMatchObject(
          state === 'held'
            ? { state: 'outcome_unknown', stage: 'turn_start_unobserved', turnStart: 'unobserved' }
            : { state: 'ready', turnStart: 'unsupported' }
        )
        expect(pane.bareEnters()).toBe(1)
      } finally {
        await pane.exit()
        db.close()
        vi.restoreAllMocks()
        vi.useRealTimers()
      }
    }
  )
})
