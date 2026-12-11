import { describe, expect, it, vi } from 'vitest'

vi.mock('../../shared/file-access/wsl-paths', () => ({
  wslHostMovableDistroOfPath: () => 'Ubuntu'
}))
vi.mock('../wsl/host-lifecycle/wsl-host-gate', () => ({ wslHostsAcceptNewWork: () => true }))
vi.mock('../wsl/host-lifecycle/wsl-host-service-instance', () => ({
  getWslHostService: () => ({ hasServerFiles: () => true, isKnownDistro: async () => true })
}))

import {
  AgentLaunchSurfaceRefusedAfterEffectsError,
  AgentLaunchSurfaceUnavailableError,
  chatOnlyLaunchRefusal
} from './agent-launch-surface-refusal'
import { withWslHostChatRecovery } from './agent-launch-wsl-host-recovery'

const settings = { requireStore: () => ({ getSettings: () => ({}) }) }
const WORKSPACE = '\\\\wsl.localhost\\Ubuntu\\home\\me\\project'

describe('WSL recovery for a chat-only agent', () => {
  it('names the WSL host path before effects and after the workspace was created', async () => {
    const before = chatOnlyLaunchRefusal('custom-acp', 'wsl_execution_runtime')
    const after = new AgentLaunchSurfaceRefusedAfterEffectsError(before.message, before.reason)
    for (const [refusal, kind] of [
      [before, AgentLaunchSurfaceUnavailableError],
      [after, AgentLaunchSurfaceRefusedAfterEffectsError]
    ] as const) {
      const recovered = await withWslHostChatRecovery(refusal, WORKSPACE, settings)
      // A refusal after effects stays one, so the launch is never reported as effect-free.
      expect(recovered).toBeInstanceOf(kind)
      expect(recovered).toMatchObject({
        reason: 'wsl_execution_runtime',
        data: { wslDistro: 'Ubuntu', nextSteps: [expect.stringContaining('Ubuntu WSL host')] }
      })
    }
  })
})
