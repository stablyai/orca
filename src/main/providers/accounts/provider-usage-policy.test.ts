import { expect, it } from 'vitest'
import type { StatusBarItem } from '../../../shared/ui-chrome/ui-chrome-types'
import { resolveProviderUsagePolicy, retainCopilotSettingsSurface } from './provider-usage-policy'

const settings = {
  disabledTuiAgents: [],
  claudeManagedAccounts: [],
  codexManagedAccounts: []
}
const hiddenItems: StatusBarItem[] = ['claude']
const closed = { hasPairedViewer: false }

it('keeps Copilot disabled while its chip is hidden and Accounts is closed', () => {
  expect(
    resolveProviderUsagePolicy(
      'copilot',
      settings,
      { statusBarVisible: true, statusBarItems: hiddenItems },
      closed
    )
  ).toBe('disabled')
})

it('fetches Copilot while the Accounts section is open without enabling other providers', () => {
  const release = retainCopilotSettingsSurface()
  try {
    expect(
      resolveProviderUsagePolicy(
        'copilot',
        settings,
        { statusBarVisible: false, statusBarItems: hiddenItems },
        closed
      )
    ).toBe('enabled')
    expect(
      resolveProviderUsagePolicy(
        'minimax',
        settings,
        { statusBarVisible: false, statusBarItems: hiddenItems },
        closed
      )
    ).toBe('disabled')
  } finally {
    release()
  }
  expect(
    resolveProviderUsagePolicy(
      'copilot',
      settings,
      { statusBarVisible: false, statusBarItems: hiddenItems },
      closed
    )
  ).toBe('disabled')
})
