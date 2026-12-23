// @vitest-environment happy-dom
// Issue #68521: with a folder group on WSL distro B selected, the Jira source used the host of the
// last-used project (distro A), so the dialog said "Connect Jira in Settings" though B had Jira.
import { cleanup, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { useComposerSourceContextState } from './source-context-state'

const distroA = toRuntimeExecutionHostId('wsl:A')
const distroB = toRuntimeExecutionHostId('wsl:B')

type Input = Parameters<typeof useComposerSourceContextState>[0]

function renderJiraSource(overrides: Partial<Input>) {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the Jira source memo reads only these fields; the target's repo/setup and other decisions are unused here.
  const input = {
    folderSourceRepos: [],
    decisions: { getMatchingLinkedTaskSourceContext: () => null },
    initialLinkedWorkItem: null,
    initialName: '',
    initialPrompt: '',
    initialNote: '',
    initialTaskSourceContext: null,
    isProjectGroupTarget: false,
    newWorkspaceDraft: null,
    persistDraft: false,
    onRepoIdOverrideChange: undefined,
    projects: [],
    repoId: '',
    selectedProjectGroup: null,
    selectedProjectHostSetupId: null,
    selectedProjectId: 'project-a',
    selectedRepo: undefined,
    selectedRepoIsGit: false,
    setInternalRepoId: vi.fn(),
    setPendingInitialWorkspaceTarget: vi.fn(),
    selectedWorkspaceTarget: {
      status: 'ready',
      target: { projectId: 'project-a', hostId: distroA, projectHostSetupId: 'setup-a' }
    },
    ...overrides
  } as Input
  const { result } = renderHook(() => useComposerSourceContextState(input))
  return result.current.smartNameJiraSourceContext
}

afterEach(cleanup)

describe('the composer Jira source host', () => {
  it('uses the selected folder group host, not the last-used project host', () => {
    const source = renderJiraSource({
      isProjectGroupTarget: true,
      selectedProjectId: 'group-b',
      selectedProjectGroup: {
        id: 'group-b',
        name: 'Group B',
        parentPath: null,
        executionHostId: distroB,
        parentGroupId: null,
        createdFrom: 'folder-scan',
        tabOrder: 0,
        isCollapsed: false,
        color: null,
        createdAt: 0,
        updatedAt: 0
      }
    })
    expect(source?.hostId).toBe(distroB)
    expect(source?.projectId).toBe('group-b')
  })

  it('still uses the workspace target host for a regular project', () => {
    expect(renderJiraSource({})?.hostId).toBe(distroA)
  })
})
