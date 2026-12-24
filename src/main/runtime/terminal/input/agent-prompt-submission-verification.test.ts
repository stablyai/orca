import { expect, it } from 'vitest'
import { observeWorkerTurnStart } from '../../rpc/methods/orchestration/worker/start/readiness/worker-start-turn-observation'
import { isTerminalSendSettlementAgent } from './agent-prompt-submission-verification'
import { startHeldPromptPane } from './held-agent-prompt-pane.test-support'

// dsh-tui 0.20 titles its terminal with `✦` at rest and a moving dot while a turn runs.
const title = (mark: string): string => `\x1b]0;${mark} 🐋 dsh\x07`
// Kimi Code reports its turns with OSC 7501, and with Orca's hooks where they are installed.
const kimiStatus = (state: string): string => `\x1b]7501;state=${state}:app=kimi-code\x1b\\`

const dsh = { agent: 'dsh', atRest: title('✦'), working: title('⠂') } as const
const kimi = { agent: 'kimi', atRest: kimiStatus('idle'), working: kimiStatus('working') } as const

// An unobserved start leaves the worker start_unknown, never ready (#60465, #39594).
it.each([
  { ...dsh, takesBrief: true, verdict: 'observed' },
  { ...dsh, takesBrief: false, verdict: 'unobserved' },
  { ...kimi, takesBrief: true, verdict: 'observed' },
  { ...kimi, takesBrief: false, verdict: 'unobserved' }
])(
  'reads a $agent worker start as $verdict when it takes its brief: $takesBrief',
  async ({ agent, atRest, working, takesBrief, verdict }) => {
    const pane = await startHeldPromptPane({
      agent,
      idleScreen: atRest,
      onEnter: () => (takesBrief ? working : undefined)
    })
    try {
      const sent = await pane.send('Run pwd and report it.', {
        inputKind: 'orchestration',
        composerReady: true,
        onHeldPromptRetry: () => undefined
      })
      expect(sent.prompt).toMatchObject({ provider: agent, observation: 'supported' })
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

it('checks for a Kimi turn start only where Orca installs its Kimi hooks', () => {
  expect(isTerminalSendSettlementAgent('kimi', { agentStatusHooksEnabled: true })).toBe(true)
  expect(isTerminalSendSettlementAgent('kimi', { agentStatusHooksEnabled: false })).toBe(false)
  expect(isTerminalSendSettlementAgent('kimi', { disabledTuiAgents: ['kimi'] })).toBe(false)
})
