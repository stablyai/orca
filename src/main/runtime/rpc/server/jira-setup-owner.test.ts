import { afterEach, describe, expect, it, vi } from 'vitest'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import { JiraSetupOwner, readJiraSetupSelector } from './jira-setup-owner'

afterEach(() => vi.restoreAllMocks())

describe('Jira setup ownership', () => {
  it('retires an awaited callback after the cumulative monotonic deadline', async () => {
    const now = vi.spyOn(performance, 'now').mockReturnValue(0)
    const owner = new JiraSetupOwner(() => true)
    try {
      now.mockReturnValue(14_000)
      let complete!: () => void
      const result = owner.wait(
        () =>
          new Promise<void>((resolve) => {
            complete = resolve
          })
      )
      now.mockReturnValue(24_001)
      complete()
      await expect(result).rejects.toMatchObject({ code: 'jira_setup_expired' })
    } finally {
      owner.retire()
    }
  })

  it('invalidates a selector that changed away and back between reads', () => {
    type Listener = (updates: Partial<GlobalSettings>, next: GlobalSettings) => void
    const listeners: Listener[] = []
    let current: Pick<GlobalSettings, 'activeRuntimeEnvironmentId'> = {
      activeRuntimeEnvironmentId: 'fake-a'
    }
    const store = {
      getSettings: () => current,
      onSettingsChanged: (listener: Listener) => {
        listeners.push(listener)
        return () => listeners.splice(listeners.indexOf(listener), 1)
      }
    }
    expect(readJiraSetupSelector(store)).toEqual({ tag: 'runtime:fake-a', epoch: 0 })
    for (const activeRuntimeEnvironmentId of ['fake-b', 'fake-a']) {
      current = { activeRuntimeEnvironmentId }
      for (const listener of listeners) {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the subscriber reads only the selector.
        listener(current, current as GlobalSettings)
      }
    }
    expect(readJiraSetupSelector(store)).toEqual({ tag: 'runtime:fake-a', epoch: 2 })
    expect(readJiraSetupSelector({ getSettings: store.getSettings })).toBeNull()
  })
})
