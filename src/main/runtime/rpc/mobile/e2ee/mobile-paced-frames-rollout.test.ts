import { afterEach, expect, it, vi } from 'vitest'
import {
  recordRolloutPayload,
  resetRolloutConfigForTests
} from '../../../../updater/rollout/rollout-flags'
import { pacedFramesEnabled } from './mobile-paced-frames-rollout'

vi.mock('../../../../persistence/loading-store/user-data-path', () => ({
  getCanonicalUserDataPath: () => '/nonexistent'
}))
vi.mock('../../../../../shared/app-lifecycle/app-environment', () => ({
  hasAppEnvironment: () => true,
  getAppEnvironment: () => ({ getVersion: () => '1.4.0' })
}))

afterEach(() => resetRolloutConfigForTests())

it('stops pacing new connections once the served rollout block turns it off', async () => {
  expect(pacedFramesEnabled()).toBe(true)
  await recordRolloutPayload({
    rollout: { version: 1, flags: { 'mobile-paced-frames': { state: 'off' } } }
  })
  expect(pacedFramesEnabled()).toBe(false)
})
