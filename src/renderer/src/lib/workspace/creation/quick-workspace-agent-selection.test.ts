import { describe, expect, it } from 'vitest'
import type {
  AgentPickerDraft,
  AgentPickerEntry
} from '../../../../../shared/agent-launch/picker/agent-launch-picker'
import { quickWorkspaceCopyPickerInputs } from './quick-workspace-agent-selection'

// The quick composer's Runs as pick leaves the picker on the base agent, so its Arguments are the base's.
const claude: AgentPickerEntry = {
  agent: 'claude',
  label: 'Claude',
  rows: [{ kind: 'cli', agent: 'claude', executionHostId: 'local', chat: true }],
  surfaces: ['chat', 'terminal'],
  defaultSurface: 'terminal',
  terminal: {},
  structured: {},
  catalog: { origin: 'unknown' },
  arguments: '--add-dir /base-only'
}
const unedited: AgentPickerDraft = { agent: 'claude', surface: 'terminal', choices: {} }

describe('quickWorkspaceCopyPickerInputs', () => {
  it("leaves a copy's saved arguments to the host when the Arguments field is unedited", () => {
    const inputs = quickWorkspaceCopyPickerInputs(unedited, claude, 'local', 'claude.code-mode')

    expect(inputs.legacyLaunchInputs?.agentArgs).toBeUndefined()
    expect(inputs.launchInputs?.agentArgs).toBeUndefined()
    expect(JSON.stringify(inputs)).not.toContain('/base-only')
    expect(inputs.legacyLaunchInputs?.sessionOptions).toMatchObject({
      agentCopy: 'claude.code-mode'
    })
  })

  it('sends Arguments edited for this launch with the copy', () => {
    const edited = { ...unedited, arguments: '--add-dir /this-launch' }

    const inputs = quickWorkspaceCopyPickerInputs(edited, claude, 'local', 'claude.code-mode')

    expect(inputs.legacyLaunchInputs?.agentArgs).toBe('--add-dir /this-launch')
  })

  it("keeps the base agent's own arguments for a launch without a copy", () => {
    const inputs = quickWorkspaceCopyPickerInputs(unedited, claude, 'local', null)

    expect(inputs.legacyLaunchInputs?.agentArgs).toBe('--add-dir /base-only')
  })
})
