import { expect, it } from 'vitest'
import { TerminalRunFactsRegister } from './terminal-run-facts'

const LAUNCH = { model: 'gpt-5.5', effort: 'high' }

it('shows launch options only for the launched process until something drives it', () => {
  const facts = new TerminalRunFactsRegister()
  facts.recordSpawnCommit({ id: 'pty-1', incarnationId: 'inc-1' })
  facts.noteLaunchSessionOptions('pty-1', 'inc-1', LAUNCH)
  facts.recordInput('pty-1', 'launch', 'codex -c model_reasoning_effort=high\r')
  expect(facts.readUntypedLaunchSessionOptions('pty-1', 'inc-1')).toEqual(LAUNCH)
  expect(facts.readUntypedLaunchSessionOptions('pty-1', 'inc-0')).toBeUndefined()

  facts.recordInput('pty-1', 'driving', '/model\r')
  expect(facts.readUntypedLaunchSessionOptions('pty-1', 'inc-1')).toBeUndefined()

  // A new process in the same pane does not inherit them, and a reattach is never a launch.
  facts.recordSpawnCommit({ id: 'pty-1', incarnationId: 'inc-2' })
  expect(facts.readUntypedLaunchSessionOptions('pty-1', 'inc-2')).toBeUndefined()
  facts.recordSpawnCommit({ id: 'pty-2', incarnationId: 'inc-3', isReattach: true })
  facts.noteLaunchSessionOptions('pty-2', 'inc-3', LAUNCH)
  expect(facts.readUntypedLaunchSessionOptions('pty-2', 'inc-3')).toBeUndefined()
})

it('counts only input that may have left a draft toward keeping an idle pane awake', () => {
  const facts = new TerminalRunFactsRegister()
  const attentionAfter = (data: string, now: number): number | null => {
    facts.recordInput('pty-1', 'driving', data, now)
    return facts.readLastAttentionInputAt('pty-1')
  }
  facts.recordSpawnCommit({ id: 'pty-1', incarnationId: 'inc-1' })

  expect(attentionAfter('\x1b[<35;10;20M', 10)).toBeNull()
  // A later hover or wheel never hides the draft that came before it.
  expect(attentionAfter('draft', 20)).toBe(20)
  for (const passing of [
    '\x1b[<35;10;20M',
    '\x1b[<35;10;20M\x1b[<63;11;20M',
    '\x1b[<64;10;20M',
    '\x1b[<65;10;20M',
    '\x1b[<95;10;20M',
    '\x1b[MC!!',
    '\x1b[M`!!'
  ]) {
    expect(attentionAfter(passing, 30), JSON.stringify(passing)).toBe(20)
  }

  // Clicks and drags can paste or pick in a TUI; arrows and mixed batches carry keys.
  let now = 40
  for (const acting of [
    '\x1b[<0;10;20M',
    '\x1b[<0;10;20m',
    '\x1b[<2;10;20M',
    '\x1b[<32;10;20M',
    '\x1b[<36;10;20M',
    '\x1b[<128;10;20M',
    '\x1b[M !!',
    '\x1b[A',
    '\x1b[<35;10;20Mx',
    'pasted\x1b[<35;10;20M'
  ]) {
    expect(attentionAfter(acting, ++now), JSON.stringify(acting)).toBe(now)
  }

  facts.recordSpawnCommit({ id: 'pty-1', incarnationId: 'inc-2' })
  expect(facts.readLastAttentionInputAt('pty-1')).toBeNull()
})
