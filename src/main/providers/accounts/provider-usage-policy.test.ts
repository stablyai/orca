import { describe, expect, it } from 'vitest'
import { DEFAULT_STATUS_BAR_ITEMS } from '../../../shared/status-bar/status-bar-defaults'
import { resolveProviderUsagePolicy } from './provider-usage-policy'

const settings = {
  disabledTuiAgents: [],
  claudeManagedAccounts: [],
  codexManagedAccounts: []
}
const context = { hasPairedViewer: false, nativeChatPreview: false }

describe('resolveProviderUsagePolicy for Copilot', () => {
  it('stops polling Copilot usage once its status bar item is unchecked, even with the agent enabled', () => {
    const shown = { statusBarVisible: true, statusBarItems: [...DEFAULT_STATUS_BAR_ITEMS] }
    const hidden = {
      statusBarVisible: true,
      statusBarItems: DEFAULT_STATUS_BAR_ITEMS.filter((item) => item !== 'copilot')
    }

    expect(resolveProviderUsagePolicy('copilot', settings, shown, context)).toBe('enabled')
    expect(resolveProviderUsagePolicy('copilot', settings, hidden, context)).toBe('disabled')
    // A paired viewer does not override the opt-out.
    expect(
      resolveProviderUsagePolicy('copilot', settings, hidden, { ...context, hasPairedViewer: true })
    ).toBe('disabled')
  })
})
