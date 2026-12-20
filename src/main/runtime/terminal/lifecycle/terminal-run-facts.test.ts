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
