import { describe, expect, it } from 'vitest'
import { trayAgentPanelSettingOn } from './tray-agent-panel-setting'

describe('trayAgentPanelSettingOn', () => {
  it('is on for macOS unless turned off', () => {
    expect(trayAgentPanelSettingOn('darwin', {})).toBe(true)
    expect(trayAgentPanelSettingOn('darwin', { showMenuBarAgentPanel: false })).toBe(false)
  })

  it('is off for Windows until turned on, whatever the macOS setting says', () => {
    expect(trayAgentPanelSettingOn('win32', { showMenuBarAgentPanel: true })).toBe(false)
    expect(trayAgentPanelSettingOn('win32', { showTrayAgentPanel: true })).toBe(true)
  })

  it('is off on Linux, which has no tray', () => {
    expect(
      trayAgentPanelSettingOn('linux', { showMenuBarAgentPanel: true, showTrayAgentPanel: true })
    ).toBe(false)
  })
})
