import { describe, expect, it } from 'vitest'
import { BrowserError } from '../../browser-error'
import { agentBrowserOfflineCommand } from './agent-browser-offline'

describe('agentBrowserOfflineCommand', () => {
  it('rejects --prefixed state operands that agent-browser would read as options', () => {
    for (const state of ['--cdp', '--session', '--download', '--curl']) {
      expect(() => agentBrowserOfflineCommand(state)).toThrow(BrowserError)
      try {
        agentBrowserOfflineCommand(state)
      } catch (error) {
        expect(error).toBeInstanceOf(BrowserError)
        expect((error as BrowserError).code).toBe('invalid_argument')
        expect((error as BrowserError).message).toContain('cannot start with "--"')
      }
    }
  })

  it('passes explicit non-flag state operands through', () => {
    expect(agentBrowserOfflineCommand('on')).toEqual(['set', 'offline', 'on'])
    expect(agentBrowserOfflineCommand('off')).toEqual(['set', 'offline', 'off'])
    expect(agentBrowserOfflineCommand('on', 'unknown')).toEqual(['set', 'offline', 'on'])
  })

  it('toggles cached offline mode when state is omitted and fails when unknown', () => {
    expect(agentBrowserOfflineCommand(undefined, false)).toEqual(['set', 'offline', 'on'])
    expect(agentBrowserOfflineCommand(undefined, true)).toEqual(['set', 'offline', 'off'])
    expect(() => agentBrowserOfflineCommand(undefined, 'unknown')).toThrow(
      'Offline mode is unknown.'
    )
  })
})
