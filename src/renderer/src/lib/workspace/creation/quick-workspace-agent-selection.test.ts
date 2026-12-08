import { describe, expect, it } from 'vitest'
import {
  LOCAL_EXECUTION_HOST_ID,
  UNRESOLVED_OWNER_HOST_ID
} from '../../../../../shared/execution-host/execution-host'
import { WORKTREE_CREATE_AGENT_OPTIONS_RUNTIME_CAPABILITY } from '../../../../../shared/remote-runtime/protocol/worktree-runtime-capabilities'
import { composerAgentSetupAvailable } from './quick-workspace-agent-selection'

describe('composerAgentSetupAvailable', () => {
  it('enables full agent setup for local, SSH worktrees, and capable paired servers, and gates older/unknown/unresolved/folder remote targets', () => {
    expect(
      composerAgentSetupAvailable({
        executionHostId: LOCAL_EXECUTION_HOST_ID,
        hostCapabilities: null,
        folderTarget: false
      })
    ).toBe(true)

    expect(
      composerAgentSetupAvailable({
        executionHostId: LOCAL_EXECUTION_HOST_ID,
        hostCapabilities: null,
        folderTarget: true
      })
    ).toBe(true)

    expect(
      composerAgentSetupAvailable({
        executionHostId: 'runtime:env-1',
        hostCapabilities: [WORKTREE_CREATE_AGENT_OPTIONS_RUNTIME_CAPABILITY],
        folderTarget: false,
        hostOnline: true
      })
    ).toBe(true)

    expect(
      composerAgentSetupAvailable({
        executionHostId: 'runtime:env-1',
        hostCapabilities: [WORKTREE_CREATE_AGENT_OPTIONS_RUNTIME_CAPABILITY],
        folderTarget: false,
        hostOnline: false
      })
    ).toBe(false)

    expect(
      composerAgentSetupAvailable({
        executionHostId: 'runtime:env-1',
        hostCapabilities: [],
        folderTarget: false
      })
    ).toBe(false)

    expect(
      composerAgentSetupAvailable({
        executionHostId: 'runtime:env-1',
        hostCapabilities: null,
        folderTarget: false
      })
    ).toBe(false)

    expect(
      composerAgentSetupAvailable({
        executionHostId: 'runtime:env-1',
        hostCapabilities: undefined,
        folderTarget: false
      })
    ).toBe(false)

    expect(
      composerAgentSetupAvailable({
        executionHostId: UNRESOLVED_OWNER_HOST_ID,
        hostCapabilities: [WORKTREE_CREATE_AGENT_OPTIONS_RUNTIME_CAPABILITY],
        folderTarget: false
      })
    ).toBe(false)

    expect(
      composerAgentSetupAvailable({
        executionHostId: 'ssh:box',
        hostCapabilities: null,
        folderTarget: false
      })
    ).toBe(true)

    expect(
      composerAgentSetupAvailable({
        executionHostId: 'runtime:env-1',
        hostCapabilities: [WORKTREE_CREATE_AGENT_OPTIONS_RUNTIME_CAPABILITY],
        folderTarget: true
      })
    ).toBe(false)

    expect(
      composerAgentSetupAvailable({
        executionHostId: 'ssh:box',
        hostCapabilities: null,
        folderTarget: true
      })
    ).toBe(false)

    expect(
      composerAgentSetupAvailable({
        executionHostId: undefined,
        hostCapabilities: [WORKTREE_CREATE_AGENT_OPTIONS_RUNTIME_CAPABILITY],
        folderTarget: false
      })
    ).toBe(false)
  })
})
