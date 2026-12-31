import { expect, it, onTestFinished } from 'vitest'
import { awaitsServerFrames, trackAwaitedServerFrames } from './awaited-server-frames'
import { runtimeEnvironment, runtimeStatusEntry } from './testing/server-layout-frames.test-fixture'

const state = {
  runtimeEnvironments: [runtimeEnvironment('server', 'r1', 1)],
  runtimeStatusByEnvironmentId: new Map([['server', runtimeStatusEntry('r1', true)]])
}

it("awaits a server's layout before its stream is open, and until the workspace is drawn", () => {
  expect(awaitsServerFrames(state, 'server', 'repo::/a')).toBe(true)
  expect(
    awaitsServerFrames({ ...state, runtimeStatusByEnvironmentId: new Map() }, 'server', 'repo::/a')
  ).toBe(false)

  const frames = trackAwaitedServerFrames(
    'server',
    () => true,
    () => true
  )
  onTestFinished(frames.close)
  frames.noteDrawn(['repo::/a'])
  expect(awaitsServerFrames(state, 'server', 'repo::/a')).toBe(false)
  expect(awaitsServerFrames(state, 'server', 'repo::/b')).toBe(true)
})
