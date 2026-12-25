import { expect, it } from 'vitest'
import { observeWorkerTurnStart } from '../../rpc/methods/orchestration/worker/start/readiness/worker-start-turn-observation'
import { startHeldPromptPane } from './held-agent-prompt-pane.test-support'

// dsh-tui 0.20 titles its terminal with `✦` at rest and a moving dot while a turn runs.
const title = (mark: string): string => `\x1b]0;${mark} 🐋 dsh\x07`

// An unobserved start leaves the worker start_unknown, never ready (#60465).
it.each([
  { takesBrief: true, verdict: 'observed' },
  { takesBrief: false, verdict: 'unobserved' }
])(
  'reads a dsh worker start as $verdict when dsh takes its brief: $takesBrief',
  async ({ takesBrief, verdict }) => {
    const pane = await startHeldPromptPane({
      agent: 'dsh',
      idleScreen: title('✦'),
      onEnter: () => (takesBrief ? title('⠂') : undefined)
    })
    try {
      const sent = await pane.send('Run pwd and report it.', {
        inputKind: 'orchestration',
        composerReady: true,
        onHeldPromptRetry: () => undefined
      })
      expect(sent.prompt).toMatchObject({ provider: 'dsh', observation: 'supported' })
      const turnStart = await observeWorkerTurnStart({
        runtime: pane.runtime,
        terminalHandle: pane.handle,
        prompt: sent.prompt,
        timeoutMs: 300
      })
      expect(turnStart.verdict).toBe(verdict)
    } finally {
      await pane.exit()
    }
  }
)
