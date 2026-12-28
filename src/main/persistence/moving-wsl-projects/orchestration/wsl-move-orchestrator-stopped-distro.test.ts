// Nothing tells Orca that a stopped distro was started from outside: its own move keeps checking.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { stateOf } from './wsl-move-orchestrator.test-support'
import { stage2Harness, type Stage2Harness } from './wsl-move-orchestrator-stage2.test-support'

const FIVE_MINUTES = 5 * 60_000

let stage2: Stage2Harness
beforeEach(async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  stage2 = stage2Harness()
  await stage2.switchOn()
  stage2.running = []
})
afterEach(async () => {
  await stage2.dispose()
  vi.restoreAllMocks()
})

it('moves a project whose stopped distro is started later, without a new wake', async () => {
  const { ports } = stage2
  await stage2.orchestrator().trigger('Ubuntu', 'project-restored')
  await ports.advance(FIVE_MINUTES)
  await ports.advance(FIVE_MINUTES)
  expect(stage2.connect).not.toHaveBeenCalled()
  stage2.expectNoMove()

  stage2.running = ['Ubuntu']
  await ports.advance(FIVE_MINUTES)
  expect(ports.start).toHaveBeenCalledTimes(1)
  expect(stateOf(stage2.orchestrator(), 'Ubuntu')).toEqual({ kind: 'done', migrationId: 'm1' })
})

it('tries again by itself after the host could not be set up, only while the distro runs', async () => {
  const { ports } = stage2
  stage2.running = ['Ubuntu']
  stage2.connect.mockRejectedValueOnce(new Error('could not download Node'))
  await stage2.orchestrator().trigger('Ubuntu', 'project-restored')
  expect(stateOf(stage2.orchestrator(), 'Ubuntu')).toMatchObject({
    kind: 'backoff',
    error: 'could not download Node'
  })

  stage2.running = []
  await ports.advance(FIVE_MINUTES)
  expect(stage2.connect).toHaveBeenCalledTimes(1)
  stage2.expectNoMove()

  stage2.running = ['Ubuntu']
  await ports.advance(FIVE_MINUTES)
  expect(ports.start).toHaveBeenCalledTimes(1)
})

it('moves at once when the user sets the failed host up by hand', async () => {
  stage2.running = ['Ubuntu']
  stage2.connect.mockRejectedValueOnce(new Error('could not download Node'))
  await stage2.orchestrator().trigger('Ubuntu', 'project-restored')
  stage2.expectNoMove()
  stage2.hostReady = true
  await stage2.orchestrator().trigger('Ubuntu', 'connect')
  expect(stage2.ports.start).toHaveBeenCalledTimes(1)
})
