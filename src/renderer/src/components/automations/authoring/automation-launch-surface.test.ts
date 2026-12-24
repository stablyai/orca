import { describe, expect, it } from 'vitest'
import { makeAutomation } from '../automations-page-fixtures'
import { automationCopyLaunchSetup, automationDraftLaunchSetup } from './automation-launch-surface'

describe('automation draft launch setup surface on create', () => {
  it('sends an explicit terminal surface on create so a Chat host does not re-decide it', () => {
    expect(
      automationDraftLaunchSetup(
        { extraAgentArgs: '', launchSetupPatch: undefined },
        'terminal',
        null
      )
    ).toEqual({
      launchSetupPatch: { surface: 'terminal' }
    })

    expect(
      automationDraftLaunchSetup(
        { extraAgentArgs: '--model opus', launchSetupPatch: undefined },
        'terminal',
        null
      )
    ).toEqual({
      launchSetupPatch: {
        surface: 'terminal',
        arguments: { kind: 'legacy-extras', value: '--model opus' }
      }
    })
  })

  it('preserves terminal explicitly when moving a legacy automation with no saved surface', () => {
    const legacy = makeAutomation({ surface: undefined, extraAgentArgs: undefined })
    const copied = automationCopyLaunchSetup(
      legacy,
      {},
      {
        name: legacy.name,
        prompt: legacy.prompt,
        agentId: legacy.agentId,
        projectId: legacy.projectId,
        workspaceMode: legacy.workspaceMode,
        timezone: legacy.timezone,
        rrule: legacy.rrule,
        dtstart: legacy.dtstart
      }
    )
    expect(copied.launchSetupPatch).toEqual({
      surface: 'terminal',
      arguments: { kind: 'legacy-extras', value: '' }
    })
  })
})
