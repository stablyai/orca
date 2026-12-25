import { expect, it } from 'vitest'
import { observeWorkerTurnStart } from '../../rpc/methods/orchestration/worker/start/readiness/worker-start-turn-observation'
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

const silentKimi = '\x1b]133;C\x07\x1b]0;Kimi Code\x07\x1b[?2004h> '

it.each([
  { kimi: 'a silent Kimi', pane: 'has shown only its title', screens: [silentKimi] },
  {
    kimi: 'a silent Kimi',
    pane: 'follows a Kimi that reported and exited',
    screens: [`\x1b]133;C\x07${kimiStatus('idle')}`, `\x1b]133;D;0\x07$ ${silentKimi}`]
  },
  {
    kimi: 'a busy Kimi',
    pane: 'reported working before the brief',
    screens: [kimi.atRest, kimi.working]
  }
])('claims no turn start from $kimi whose pane $pane', async ({ screens }) => {
  const pane = await startHeldPromptPane({
    agent: 'kimi',
    idleScreen: '',
    onEnter: () => 'Reading the brief\r\n'
  })
  try {
    for (const screen of screens) {
      await pane.paint(screen)
    }
    // A finished command drops the launch agent; the foreground read then names the new one.
    await pane.runtime.refreshPtyForegroundAgentFromController('pty-kimi')
    const { prompt } = await pane.send('Run pwd and report it.', {
      inputKind: 'orchestration',
      composerReady: true,
      onHeldPromptRetry: () => undefined
    })
    expect(prompt).toMatchObject({ provider: 'unsupported', observation: 'unsupported' })
    const turnStart = await observeWorkerTurnStart({
      runtime: pane.runtime,
      terminalHandle: pane.handle,
      prompt,
      timeoutMs: 300
    })
    expect(turnStart.verdict).toBe('unsupported')
  } finally {
    await pane.exit()
  }
})
