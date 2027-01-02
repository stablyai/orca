import { describe, expect, it } from 'vitest'
import { pluginPageNotShownReason } from './plugin-view-shown'

const tabKey = 'plugin:demo:home'

describe('pluginPageNotShownReason', () => {
  it('returns null when the requested plugin page is currently open', () => {
    expect(
      pluginPageNotShownReason(
        {
          activeView: 'plugins',
          worktreeNavHistory: [
            { kind: 'plugin-page', tabKey, title: 'Home', pluginName: 'Demo' }
          ],
          worktreeNavHistoryIndex: 0
        },
        tabKey
      )
    ).toBeNull()
  })

  it('returns a reason when another plugin page is open', () => {
    expect(
      pluginPageNotShownReason(
        {
          activeView: 'plugins',
          worktreeNavHistory: [
            { kind: 'plugin-page', tabKey: 'plugin:demo:other', title: 'Other', pluginName: 'Demo' }
          ],
          worktreeNavHistoryIndex: 0
        },
        tabKey
      )
    ).toBe('the plugin page is not open')
  })

  it('returns a reason when activeView is not plugins', () => {
    expect(
      pluginPageNotShownReason(
        {
          activeView: 'terminal',
          worktreeNavHistory: [
            { kind: 'plugin-page', tabKey, title: 'Home', pluginName: 'Demo' }
          ],
          worktreeNavHistoryIndex: 0
        },
        tabKey
      )
    ).toBe('the plugin page is not open')
  })
})
