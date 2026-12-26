import { describe, expect, it } from 'vitest'
import { agentCopySettingsRuntime } from './structured-agent-copy-launch-resolver'

describe('agentCopySettingsRuntime', () => {
  const settings = {
    agentCmdOverrides: { pi: '/usr/bin/pi-old' },
    agentCopies: [{ id: 'pi.current', name: 'Current', agent: 'pi' as const, command: '/opt/pi' }]
  }
  const runtime = { requireStore: () => ({ getSettings: () => settings }) }

  it("reads a copy launch's checks from the copy's own command", () => {
    const copied = agentCopySettingsRuntime(runtime, 'pi.current').requireStore().getSettings()
    expect(copied.agentCmdOverrides?.pi).toBe('/opt/pi')
  })

  it('keeps the base command for a launch without a copy', () => {
    expect(agentCopySettingsRuntime(runtime, undefined)).toBe(runtime)
  })
})
