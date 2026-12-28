import { describe, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '../../../../shared/orca-profiles/constants'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import { withDurableRuntimeStore } from '../../construction/test-context/runtime-durable-store-fixture'
import { RuntimeClientSettingsController } from './runtime-client-settings'

// Keep settings.update tests off the real ~/.claude directory on CI runners with claude on PATH.
vi.mock('../../../claude/agent-view/agent-view-service', () => ({
  getClaudeAgentViewService: () => ({ reconcile: vi.fn().mockResolvedValue(undefined) })
}))

type StoredSettings = ReturnType<RuntimeStore['getSettings']>

function settingsGet(settings: StoredSettings) {
  return new RuntimeClientSettingsController({ getSettings: () => settings }).get()
}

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

describe('settings.get terminalScrollOnUserInput', () => {
  const defaults = getDefaultSettings('/home/user')

  it('reports the desktop Scroll to Bottom on Input setting to paired clients', () => {
    const off = settingsGet({ ...defaults, terminalScrollOnUserInput: false })
    const on = settingsGet({ ...defaults, terminalScrollOnUserInput: true })
    expect(off.terminalScrollOnUserInput).toBe(false)
    expect(on.terminalScrollOnUserInput).toBe(true)
  })

  it('reports on when the stored setting is missing', () => {
    const { terminalScrollOnUserInput: _omitted, ...stored } = defaults
    expect(settingsGet(stored).terminalScrollOnUserInput).toBe(true)
  })

  it('leaves it out of settings.update replies so paired browsers keep their own', async () => {
    let stored: GlobalSettings = { ...defaults, terminalScrollOnUserInput: false }
    const controller = new RuntimeClientSettingsController({
      getSettings: () => stored,
      updateSettings: (updates: Partial<GlobalSettings>) => {
        stored = { ...stored, ...updates }
        return stored
      },
      runDurableMutation: vi.fn()
    })
    const reply = await controller.update({ machineName: 'server' })
    expect(reply.machineName).toBe('server')
    expect(Object.hasOwn(reply, 'terminalScrollOnUserInput')).toBe(false)
    expect(controller.get().terminalScrollOnUserInput).toBe(false)
  })
})
