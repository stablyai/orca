import { describe, expect, it } from 'vitest'
import type { RuntimeTerminalPromptDelivery } from '../../../../shared/terminal/runtime/runtime-terminal-send-contract'
import { TerminalPromptQueueEngine } from './prompt-queue-engine'
import type { PromptQueueHost, PromptQueueSessionRead } from './prompt-queue-host'

const PANE = 'tab-1:11111111-1111-4111-8111-111111111111'
const NOW = 1_000_000
const SESSION = {
  ptyId: 'pty-1',
  processIncarnation: 'inc-1',
  generation: 1,
  agent: 'claude' as const,
  agentEpoch: 0
}

/** An agent that starts a turn on every submitted prompt and ends it only when the test says so. */
function scriptedAgent() {
  let working = false
  let workingSequence = 0
  let withholdEnter = false
  let session: PromptQueueSessionRead = { kind: 'agent', binding: SESSION }
  const idleWaiters: (() => void)[] = []
  const sent: string[] = []
  const host: PromptQueueHost = {
    resolvePane: () => ({ handle: 'term-1', ptyId: 'pty-1' }),
    readSession: () => session,
    readActivity: () => ({
      generation: 1,
      permissionSequence: 0,
      workingSequence,
      explicitWorkingStartedAt: null,
      outputSequence: 0,
      status: working ? 'working' : 'idle'
    }),
    readBlocker: () => (working ? { kind: 'busy' } : null),
    waitReady: (_target, signal) =>
      working
        ? new Promise((resolve) => {
            idleWaiters.push(() => resolve('ready'))
            signal.addEventListener('abort', () => resolve('aborted'), { once: true })
          })
        : Promise.resolve('ready'),
    readScreen: () => ({
      outputSequence: 0,
      lastOutputAt: NOW - 60_000,
      composerText: null
    }),
    readTurnInterrupted: () => false,
    send: async (_target, text, options) => {
      options.beforeFirstWrite()
      sent.push(text)
      options.onSubmitWritten()
      const prompt: RuntimeTerminalPromptDelivery = {
        requestId: options.requestId,
        stages: withholdEnter ? ['input_accepted'] : ['input_accepted', 'turn_started'],
        provider: 'claude',
        observation: 'supported',
        processIncarnation: SESSION.processIncarnation,
        generation: 1,
        baselineWorkingSequence: workingSequence,
        baselineExplicitWorkingStartedAt: null,
        baselinePermissionSequence: 0,
        submit: withholdEnter
          ? { pastedAt: 1, withheldFor: 'terminal-input' }
          : { pastedAt: 1, enteredAt: 1 }
      }
      if (!withholdEnter) {
        working = true
        workingSequence += 1
        options.onInputAccepted({ handle: 'term-1', accepted: true, bytesWritten: 1, prompt })
      }
      return { handle: 'term-1', accepted: true, bytesWritten: 1, prompt }
    },
    now: () => NOW
  }
  return {
    host,
    sent,
    finishTurn: (): void => {
      working = false
      for (const wake of idleWaiters.splice(0)) {
        wake()
      }
    },
    withholdEnter: (): void => {
      withholdEnter = true
    },
    replaceSession: (): void => {
      session = { kind: 'agent', binding: { ...SESSION, processIncarnation: 'inc-2' } }
    }
  }
}

async function settle(): Promise<void> {
  for (let i = 0; i < 20; i++) {
    await new Promise((resolve) => setTimeout(resolve, 0))
  }
}

let ids = 0
const newId = (): string => `item-${++ids}`

describe('TerminalPromptQueueEngine', () => {
  it('sends each prompt once, in queue order, and only after the previous turn ended', async () => {
    const agent = scriptedAgent()
    const engine = new TerminalPromptQueueEngine(agent.host, newId)
    engine.update(PANE, { kind: 'enqueue', text: 'A' })
    engine.update(PANE, { kind: 'enqueue', text: 'B' })
    engine.update(PANE, { kind: 'enqueue', text: 'C' })
    await settle()
    expect(agent.sent).toEqual(['A'])

    const [, b, c] = engine.snapshot(PANE)!.items
    // Reordering never moves the prompt already in the agent's hands, nor resumes anything.
    engine.update(PANE, { kind: 'move-to-front', itemId: c!.id })
    expect(engine.snapshot(PANE)!.items.map((item) => item.text)).toEqual(['A', 'C', 'B'])
    // Repeated wake-ups for the same turn change nothing.
    engine.wakePane(PANE)
    engine.wakePane(PANE)
    await settle()
    expect(agent.sent).toEqual(['A'])

    // Only a subscribed client takes an edit, and only the hold it took can save.
    const published: number[] = []
    engine.subscribe(() => {}, 'window-1')
    engine.subscribe((event) => published.push(...event.queues.map((q) => q.revision)), 'window-2')
    expect(
      engine.update(PANE, { kind: 'begin-edit', itemId: b!.id, subscriberId: 'gone' }).ok
    ).toBe(false)
    expect(
      engine.update(PANE, { kind: 'save-edit', itemId: b!.id, text: 'X', subscriberId: 'window-1' })
        .ok
    ).toBe(false)
    // An open edit holds the whole queue even after the turn ends, and only its own client ends it.
    engine.update(PANE, { kind: 'begin-edit', itemId: b!.id, subscriberId: 'window-1' })
    // A second stream of the same client closing (a reconnect) keeps the hold.
    engine.subscribe(() => {}, 'window-1')()
    expect(
      engine.update(PANE, { kind: 'begin-edit', itemId: b!.id, subscriberId: 'window-2' }).ok
    ).toBe(false)
    engine.update(PANE, { kind: 'cancel-edit', itemId: b!.id, subscriberId: 'window-2' })
    agent.finishTurn()
    agent.finishTurn()
    await settle()
    expect(agent.sent).toEqual(['A'])
    expect(engine.snapshot(PANE)!.waiting).toBe('editing')

    engine.update(PANE, { kind: 'save-edit', itemId: b!.id, text: 'B2', subscriberId: 'window-1' })
    await settle()
    expect(agent.sent).toEqual(['A', 'C'])
    agent.finishTurn()
    await settle()
    expect(agent.sent).toEqual(['A', 'C', 'B2'])
    agent.finishTurn()
    await settle()
    expect(agent.sent).toEqual(['A', 'C', 'B2'])
    expect(engine.snapshot(PANE)).toBeNull()
    // A pane's next queue outranks every frame of its last, so a late stale one cannot hide it.
    const next = engine.update(PANE, { kind: 'enqueue', text: 'D' }).snapshot!
    expect(next.revision).toBeGreaterThan(Math.max(...published))
  })

  it('never resends an unconfirmed prompt and never sends to a replaced session', async () => {
    const agent = scriptedAgent()
    const engine = new TerminalPromptQueueEngine(agent.host, newId)
    agent.withholdEnter()
    engine.update(PANE, { kind: 'enqueue', text: 'A' })
    engine.update(PANE, { kind: 'enqueue', text: 'B' })
    await settle()
    const uncertain = engine.snapshot(PANE)!
    expect(agent.sent).toEqual(['A'])
    expect(uncertain.paused).toBe('uncertain')
    expect(uncertain.items.map((item) => item.state)).toEqual(['uncertain', 'pending'])
    expect(engine.update(PANE, { kind: 'resume' }).ok).toBe(false)
    engine.wakePane(PANE)
    await settle()
    expect(agent.sent).toEqual(['A'])

    const firstAttempt = uncertain.items[0]!.id
    engine.update(PANE, { kind: 'resolve-uncertain', itemId: firstAttempt, outcome: 'not-sent' })
    await settle()
    expect(agent.sent).toEqual(['A', 'A'])
    const retry = engine.snapshot(PANE)!
    expect(retry.items.map((item) => item.state)).toEqual(['uncertain', 'pending'])
    // A late answer about the first attempt must not settle the retry.
    expect(
      engine.update(PANE, { kind: 'resolve-uncertain', itemId: firstAttempt, outcome: 'sent' }).ok
    ).toBe(false)
    expect(engine.snapshot(PANE)!.items.map((item) => item.state)).toEqual(['uncertain', 'pending'])

    engine.update(PANE, {
      kind: 'resolve-uncertain',
      itemId: retry.items[0]!.id,
      outcome: 'sent'
    })
    agent.replaceSession()
    engine.wakePty('pty-1')
    await settle()
    engine.update(PANE, { kind: 'resume' })
    await settle()
    expect(agent.sent).toEqual(['A', 'A'])
    expect(engine.snapshot(PANE)!.items.map((item) => item.state)).toEqual(['orphaned'])
  })
})
