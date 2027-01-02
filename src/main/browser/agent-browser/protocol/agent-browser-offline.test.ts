import { describe, expect, it } from 'vitest'
import { agentBrowserOfflineCommand } from './agent-browser-offline'

describe('agentBrowserOfflineCommand', () => {
  it('never hands the helper a value it would read as the opposite of what was asked', () => {
    for (const state of ['off', 'OFF', 'Off', 'false', 'FALSE']) {
      expect(agentBrowserOfflineCommand(state)).toEqual(['set', 'offline', 'off'])
    }
    for (const state of ['on', 'ON', 'true']) {
      expect(agentBrowserOfflineCommand(state)).toEqual(['set', 'offline', 'on'])
    }
    for (const state of ['disable', '0', 'no', ' off', 'offline', '']) {
      expect(() => agentBrowserOfflineCommand(state)).toThrow('expected on or off')
    }
    expect(agentBrowserOfflineCommand(undefined, true)).toEqual(['set', 'offline', 'off'])
    expect(agentBrowserOfflineCommand(undefined)).toEqual(['set', 'offline', 'on'])
  })
})
