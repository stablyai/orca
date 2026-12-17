import { createElement, useState } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { BaseRefSearchResult } from '../../../../src/shared/repository/repo-types'
import type { RepoSummary } from '../mobile-tasks-provider-detail-types'
import type {
  ActionableTaskItem,
  WorkspaceCreateDraft
} from '../mobile-tasks-project-workspace-types'
import { useMobileTasksWorkspaceCreateProjection } from '../project-board/use-mobile-tasks-workspace-create-projection'
import type { ConnectionPresentationModel } from '../screen-state/use-mobile-tasks-connection-presentation'
import { renderMobileTasksWorkspaceCreateRepoPicker } from './mobile-tasks-workspace-create-drawer'

vi.mock('react-native', () => ({
  StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 },
  Platform: { OS: 'ios', select: (o: Record<string, unknown>) => o.ios },
  useColorScheme: () => 'dark',
  Appearance: { getColorScheme: () => 'dark', addChangeListener: () => ({ remove: () => {} }) }
}))
vi.mock('../../components/bottom-drawer/BottomDrawer', () => ({ BottomDrawer: () => null }))
vi.mock('../../components/motion/AutoHeight', () => ({ AutoHeight: () => null }))
vi.mock('../../components/sheets/PickerModal', () => ({
  PickerModal: (props: Record<string, unknown>) => createElement('PickerModal', props)
}))

type ProjectionModel = Parameters<typeof useMobileTasksWorkspaceCreateProjection>[0]

const linearItem: Extract<ActionableTaskItem, { provider: 'linear' }> = {
  key: 'linear:ORC-970',
  provider: 'linear',
  title: 'Folder task',
  subtitle: 'ORC-970',
  status: 'Todo',
  updatedAt: '2026-12-05T00:00:00Z',
  source: {
    id: 'issue-970',
    identifier: 'ORC-970',
    title: 'Folder task',
    branchName: 'neil/orc-970-folder-task',
    url: 'https://linear.app/orca/issue/ORC-970/folder-task',
    state: { name: 'Todo', type: 'unstarted', color: '#ccc' },
    team: { id: 'team-1', name: 'Orca', key: 'ORC' },
    labels: [],
    labelIds: [],
    priority: 0,
    updatedAt: '2026-12-05T00:00:00Z'
  }
}

const gitRepo: RepoSummary = { id: 'repo-git', displayName: 'orca', path: '/r/orca', kind: 'git' }
const folderProject: RepoSummary = {
  id: 'project-folder',
  displayName: 'Multi-Repo Project',
  path: '/r/multi',
  kind: 'folder'
}
const pickedBase: BaseRefSearchResult = {
  refName: 'origin/feature-x',
  localBranchName: 'feature-x'
}

let root: ReactTestRenderer | null = null

afterEach(() => {
  act(() => root?.unmount())
  root = null
})

function mountRepoPicker() {
  const state: {
    workspaceBaseBranch: BaseRefSearchResult | null
    workspaceBranchNameOverride: string | undefined
  } = { workspaceBaseBranch: null, workspaceBranchNameOverride: undefined }
  function Harness() {
    const [workspaceCreateDraft, setWorkspaceCreateDraft] = useState<WorkspaceCreateDraft | null>({
      item: linearItem
    })
    const [workspaceBaseBranch, setWorkspaceBaseBranch] = useState<BaseRefSearchResult | null>(
      pickedBase
    )
    const [workspaceBranchNameOverride, setWorkspaceBranchNameOverride] = useState<
      string | undefined
    >('feature-x')
    state.workspaceBaseBranch = workspaceBaseBranch
    state.workspaceBranchNameOverride = workspaceBranchNameOverride
    const noop = () => {}
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests supply the slice of ProjectMetadataLoadingModel read by the projection and the repo picker.
    const model = {
      repos: [gitRepo, folderProject],
      runtimeTaskSettings: { disabledTuiAgents: [] },
      setShowWorkspaceBaseBranchPicker: noop,
      setShowWorkspaceCreateRepoPicker: noop,
      setWorkspaceBaseBranch,
      setWorkspaceBranchAutoName: noop,
      setWorkspaceBranchNameOverride,
      setWorkspaceCreateDraft,
      showWorkspaceCreateRepoPicker: true,
      t: (_key: string, fallback: string) => fallback,
      taskUiReady: true,
      workspaceAgent: null,
      workspaceBranchNameOverride,
      workspaceCreateDraft,
      workspaceDetectedAgentIds: null,
      workspaceRepoOptions: [],
      workspaceRepos: [gitRepo, folderProject],
      workspaceSparseDraft: null,
      workspaceSparsePresets: [],
      workspaceSshConnecting: null,
      workspaceSshState: {}
    } as unknown as ProjectionModel
    const projection = useMobileTasksWorkspaceCreateProjection(model)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the repo picker reads only the projection fields above.
    const pickerModel = projection as unknown as ConnectionPresentationModel
    return renderMobileTasksWorkspaceCreateRepoPicker(pickerModel)
  }
  act(() => {
    root = create(<Harness />)
  })
  const select = (repoId: string) => {
    act(() => {
      root?.root.find((node) => String(node.type) === 'PickerModal').props.onSelect(repoId)
    })
  }
  return { state, select }
}

describe('renderMobileTasksWorkspaceCreateRepoPicker', () => {
  it('clears the picked base branch and its branch name when the target changes', () => {
    const { state, select } = mountRepoPicker()

    select('repo-git')
    expect(state.workspaceBaseBranch).toEqual(pickedBase)
    expect(state.workspaceBranchNameOverride).toBe('feature-x')

    select('project-folder')
    expect(state.workspaceBaseBranch).toBeNull()
    expect(state.workspaceBranchNameOverride).toBeUndefined()
  })

  it('does not list uninstalled agents when detection is null and keeps a saved agent choice', () => {
    const readOptions = (
      detected: Set<string> | null,
      workspaceAgent: ProjectionModel['workspaceAgent']
    ) => {
      let options: string[] = []
      function Probe() {
        const noop = () => {}
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests supply the slice of ProjectMetadataLoadingModel read by the projection.
        const model = {
          repos: [gitRepo],
          runtimeTaskSettings: { disabledTuiAgents: [] },
          setShowWorkspaceBaseBranchPicker: noop,
          setShowWorkspaceCreateRepoPicker: noop,
          setWorkspaceBaseBranch: noop,
          setWorkspaceBranchAutoName: noop,
          setWorkspaceBranchNameOverride: noop,
          setWorkspaceCreateDraft: noop,
          showWorkspaceCreateRepoPicker: false,
          t: (_key: string, fallback: string) => fallback,
          taskUiReady: true,
          workspaceAgent,
          workspaceBranchNameOverride: undefined,
          workspaceCreateDraft: { item: linearItem },
          workspaceDetectedAgentIds: detected,
          workspaceRepoOptions: [],
          workspaceRepos: [gitRepo],
          workspaceSparseDraft: null,
          workspaceSparsePresets: [],
          workspaceSshConnecting: null,
          workspaceSshState: {}
        } as unknown as ProjectionModel
        options = useMobileTasksWorkspaceCreateProjection(model).workspaceAgentOptions.map(
          (option) => option.value
        )
        return null
      }
      act(() => {
        root = create(<Probe />)
      })
      act(() => root?.unmount())
      root = null
      return options
    }

    expect(readOptions(null, null)).toEqual(['blank'])
    expect(readOptions(null, 'codex')).toEqual(['codex', 'blank'])
    expect(readOptions(new Set(['claude']), 'codex')).toEqual(['claude', 'codex', 'blank'])
  })
})
