import { expect, it, vi } from 'vitest'
import { getDefaultSettings } from '../../../../shared/orca-profiles/constants'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import { withDurableRuntimeStore } from '../../construction/test-context/runtime-durable-store-fixture'
import { RuntimeClientSettingsController } from './runtime-client-settings'

// Keep settings.update tests off the real ~/.claude directory on CI runners with claude on PATH.
vi.mock('../../../claude/agent-view/agent-view-service', () => ({
  getClaudeAgentViewService: () => ({ reconcile: vi.fn().mockResolvedValue(undefined) })
}))

it('returns saved filters only for filter writes and waits for persistence', async () => {
  const githubSavedFilters = [{ id: 'a', name: 'Open', query: 'is:open' }]
  let stored = getDefaultSettings('/home/user')
  const flush = vi
    .fn()
    .mockResolvedValueOnce(undefined)
    .mockRejectedValueOnce(new Error('disk full'))
    .mockResolvedValue(undefined)
  const controller = new RuntimeClientSettingsController(
    withDurableRuntimeStore({
      getSettings: () => stored,
      updateSettings: (updates: Partial<GlobalSettings>) => {
        stored = { ...stored, ...updates }
        return stored
      },
      flushPendingOrThrowAsync: flush
    })
  )
  expect((await controller.update({ githubSavedFilters })).githubSavedFilters).toEqual(
    githubSavedFilters
  )
  expect(await controller.update({ machineName: 'server' })).not.toHaveProperty(
    'githubSavedFilters'
  )
  await expect(
    controller.update({ githubSavedFilters: [], expectedGitHubSavedFilters: [] })
  ).rejects.toThrow('github_saved_filters_changed')
  expect(controller.get().githubSavedFilters).toEqual(githubSavedFilters)
  await expect(
    controller.update({ githubSavedFilters: [], expectedGitHubSavedFilters: githubSavedFilters })
  ).rejects.toThrow('disk full')
  // A failed write must not stay live, or a retry from the same list would look stale.
  expect(controller.get().githubSavedFilters).toEqual(githubSavedFilters)
  expect(
    (
      await controller.update({
        githubSavedFilters: [],
        expectedGitHubSavedFilters: githubSavedFilters
      })
    ).githubSavedFilters
  ).toEqual([])
})
