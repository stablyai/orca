import { expect, it, vi } from 'vitest'
import { getDefaultSettings } from '../../../../shared/orca-profiles/constants'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import { RuntimeClientSettingsController } from './runtime-client-settings'

// Keep settings.update tests off the real ~/.claude directory on CI runners with claude on PATH.
vi.mock('../../../claude/agent-view/agent-view-service', () => ({
  getClaudeAgentViewService: () => ({ reconcile: vi.fn().mockResolvedValue(undefined) })
}))

it('reports bare #123 linking to phones but not in update replies, so paired browsers keep their own', async () => {
  let stored: GlobalSettings = getDefaultSettings('/home/user')
  const controller = new RuntimeClientSettingsController({
    getSettings: () => stored,
    updateSettings: (updates: Partial<GlobalSettings>) => {
      stored = { ...stored, ...updates }
      return stored
    },
    runDurableMutation: vi.fn()
  })
  expect(controller.get().nativeChatLinkBareGitHubReferences).toBe(true)

  stored = { ...stored, nativeChatLinkBareGitHubReferences: false }
  expect(controller.get().nativeChatLinkBareGitHubReferences).toBe(false)
  const reply = await controller.update({ machineName: 'server' })
  expect(reply.machineName).toBe('server')
  expect(Object.hasOwn(reply, 'nativeChatLinkBareGitHubReferences')).toBe(false)
})
