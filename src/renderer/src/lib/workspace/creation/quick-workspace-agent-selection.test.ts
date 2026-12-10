import { describe, expect, it } from 'vitest'
import {
  LOCAL_EXECUTION_HOST_ID,
  UNRESOLVED_OWNER_HOST_ID
} from '../../../../../shared/execution-host/execution-host'
import {
  PROJECT_GROUP_FOLDER_SETUP_RUNTIME_CAPABILITY,
  WORKTREE_CREATE_AGENT_OPTIONS_RUNTIME_CAPABILITY
} from '../../../../../shared/remote-runtime/protocol/worktree-runtime-capabilities'
import type {
  AgentPickerDraft,
  AgentPickerEntry
} from '../../../../../shared/agent-launch/picker/agent-launch-picker'
import {
  composerAgentSetupAvailable,
  quickWorkspaceCopyPickerInputs
} from './quick-workspace-agent-selection'

describe('composerAgentSetupAvailable', () => {
  it('enables full agent setup for local, SSH worktrees, and capable paired servers (including folder targets), and gates older/unknown/unresolved/SSH-folder remote targets', () => {
    expect(
      composerAgentSetupAvailable({
        executionHostId: LOCAL_EXECUTION_HOST_ID,
        hostCapabilities: null,
        folderTarget: null
      })
    ).toBe(true)

    expect(
      composerAgentSetupAvailable({
        executionHostId: LOCAL_EXECUTION_HOST_ID,
        hostCapabilities: null,
        folderTarget: 'project-group'
      })
    ).toBe(true)

    expect(
      composerAgentSetupAvailable({
        executionHostId: 'runtime:env-1',
        hostCapabilities: [WORKTREE_CREATE_AGENT_OPTIONS_RUNTIME_CAPABILITY],
        folderTarget: null,
        hostOnline: true
      })
    ).toBe(true)

    expect(
      composerAgentSetupAvailable({
        executionHostId: 'runtime:env-1',
        hostCapabilities: [WORKTREE_CREATE_AGENT_OPTIONS_RUNTIME_CAPABILITY],
        folderTarget: null,
        hostOnline: false
      })
    ).toBe(false)

    expect(
      composerAgentSetupAvailable({
        executionHostId: 'runtime:env-1',
        hostCapabilities: [],
        folderTarget: null
      })
    ).toBe(false)

    expect(
      composerAgentSetupAvailable({
        executionHostId: 'runtime:env-1',
        hostCapabilities: null,
        folderTarget: null
      })
    ).toBe(false)

    expect(
      composerAgentSetupAvailable({
        executionHostId: 'runtime:env-1',
        hostCapabilities: undefined,
        folderTarget: null
      })
    ).toBe(false)

    expect(
      composerAgentSetupAvailable({
        executionHostId: UNRESOLVED_OWNER_HOST_ID,
        hostCapabilities: [WORKTREE_CREATE_AGENT_OPTIONS_RUNTIME_CAPABILITY],
        folderTarget: null
      })
    ).toBe(false)

    expect(
      composerAgentSetupAvailable({
        executionHostId: 'ssh:box',
        hostCapabilities: null,
        folderTarget: null
      })
    ).toBe(true)

    expect(
      composerAgentSetupAvailable({
        executionHostId: 'runtime:env-1',
        hostCapabilities: [PROJECT_GROUP_FOLDER_SETUP_RUNTIME_CAPABILITY],
        folderTarget: 'project-group',
        hostOnline: true
      })
    ).toBe(true)

    expect(
      composerAgentSetupAvailable({
        executionHostId: 'runtime:env-1',
        hostCapabilities: [WORKTREE_CREATE_AGENT_OPTIONS_RUNTIME_CAPABILITY],
        folderTarget: 'project-group'
      })
    ).toBe(false)

    expect(
      composerAgentSetupAvailable({
        executionHostId: 'runtime:env-1',
        hostCapabilities: [WORKTREE_CREATE_AGENT_OPTIONS_RUNTIME_CAPABILITY],
        folderTarget: 'folder-repo',
        hostOnline: true
      })
    ).toBe(true)

    expect(
      composerAgentSetupAvailable({
        executionHostId: 'ssh:box',
        hostCapabilities: null,
        folderTarget: 'project-group'
      })
    ).toBe(false)

    expect(
      composerAgentSetupAvailable({
        executionHostId: 'ssh:box',
        hostCapabilities: null,
        folderTarget: 'folder-repo'
      })
    ).toBe(false)

    expect(
      composerAgentSetupAvailable({
        executionHostId: undefined,
        hostCapabilities: [WORKTREE_CREATE_AGENT_OPTIONS_RUNTIME_CAPABILITY],
        folderTarget: null
      })
    ).toBe(false)
  })
})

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
