import { describe, expect, it } from 'vitest'
import { PluginStatusBarState } from '../../status-bar/plugin-status-bar-state'
import { bindPluginHostServices } from './plugin-host-service-bindings'

function services() {
  const state = new PluginStatusBarState()
  const bound = bindPluginHostServices({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: statusBar.update reads no delegate method.
    delegate: {} as never,
    pluginsDataDir: '/unused',
    statusBar: state,
    declaredStatusBarItemIds: ['inbox'],
    declaredCommandIds: ['decisions.open']
  })
  return { state, statusBar: bound.statusBar! }
}

describe('statusBar.update menu commands', () => {
  it('refuses a row whose command the plugin does not contribute, and keeps the old menu', () => {
    const { state, statusBar } = services()
    const menu = (command: string) => [{ id: 'open', label: 'Open', command }]
    statusBar.update('p', 'inbox', { menu: menu('decisions.open') })
    expect(() => statusBar.update('p', 'inbox', { menu: menu('other.command') })).toThrow(
      /no contributes.commands entry is named other.command/
    )
    expect(state.snapshot().p?.inbox?.menu).toEqual(menu('decisions.open'))
  })
})
