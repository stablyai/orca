import { describe, expect, it } from 'vitest'
import type {
  AgentPickerDraft,
  AgentPickerEntry
} from '../../../../../shared/agent-launch/picker/agent-launch-picker'
import { quickWorkspaceCopyPickerInputs } from './quick-workspace-agent-selection'
import { buildRuntimeWorktreeCreateParams } from '@/store/slices/worktrees/create/worktree-create-payload'
import { makeVisiblePendingWorktreeCreation } from './pending-worktree-creation.test-fixture'
import { worktreeCreationAgentLaunchOptions } from './worktree-creation-host-agent-launch'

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
  it("keeps the base agent's saved effort out of a copy's chat launch payload", () => {
    const entry = { ...claude, structured: { model: 'opus', options: { effort: 'high' } } }
    const draft: AgentPickerDraft = { agent: 'claude', surface: 'chat', choices: { model: 'opus' } }
    const copy = quickWorkspaceCopyPickerInputs(draft, entry, 'local', 'claude.work')
    expect(copy.launchInputs?.chatSessionOptions).toEqual({
      model: 'opus',
      agentCopy: 'claude.work'
    })
    const explicit = quickWorkspaceCopyPickerInputs(
      { ...draft, choices: { model: 'opus', options: { effort: 'low' } } },
      entry,
      'local',
      'claude.work'
    )
    expect(explicit.launchInputs?.chatSessionOptions?.effort).toBe('low')
  })

  it('sends the copy for the WSL host check without starting a terminal for a deferred chat', () => {
    const { launchInputs } = quickWorkspaceCopyPickerInputs(
      unedited,
      claude,
      'local',
      'claude.code-mode'
    )
    const options = worktreeCreationAgentLaunchOptions({
      ...makeVisiblePendingWorktreeCreation('create').request,
      agent: 'claude',
      agentLaunchRoute: 'structured-native-chat',
      launchInputs
    })
    const params = buildRuntimeWorktreeCreateParams(
      { repoId: 'repo', name: 'app', createdWithAgent: 'claude', options },
      { name: 'app' }
    )
    expect(params.startupSessionOptions).toEqual({ agentCopy: 'claude.code-mode' })
    expect(params.startupAgent).toBeUndefined()
  })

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
