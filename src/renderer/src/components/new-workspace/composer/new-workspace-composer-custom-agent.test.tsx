// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import type React from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import type { AgentPickerChoice } from '@/components/agent/agent-picker-search-rows'
import type { CustomAcpAgentId } from '../../../../../shared/agent-launch/custom-acp/custom-acp-agent'

// This computer defines one custom ACP agent, and the workspace runs here.
const host = vi.hoisted(() => ({
  folderTarget: false,
  submitQuick: vi.fn(async () => {}),
  customAgents: [{ agent: 'custom-acp-evot', label: 'evot', executionHostId: 'local' }]
}))

vi.mock('@/components/agent/launch-menu/use-new-tab-agent-menu-rows', () => ({
  useAgentMenuObservation: () => ({
    model: {
      state: 'settled',
      rows: [],
      customAgents: host.customAgents,
      pickerContext: { executionHostId: 'local' }
    },
    hostCapabilities: [],
    hostOnline: true,
    preferences: { agentLaunchChoices: {}, defaultTuiAgent: undefined, disabledTuiAgents: [] },
    preferencesPending: false,
    preferencesInherited: false,
    contextKey: 'local',
    selectionFor: () => ({ ready: true, choice: { route: 'terminal-tui' } })
  })
}))
vi.mock('@/lib/agent-session/launch/inventory/host-chat-program-acquisition', () => ({
  useAgentsOfferedForLaunch: () => new Set(['claude'])
}))
vi.mock('@/lib/agent-session/launch/inventory/host-chat-program', () => ({
  agentChoicePending: () => false
}))
vi.mock('@/hooks/useComposerState', () => ({
  useComposerState: () => ({
    cardProps: {
      detectedAgentIds: new Set(['claude']),
      agentRows: { target: { workspace: { kind: 'worktree', repoId: 'r' } } },
      projectOptions: host.folderTarget ? [{ id: 'g', kind: 'project-group' }] : [],
      selectedProjectId: host.folderTarget ? 'g' : null,
      selectedRepoIsGit: true,
      name: '',
      note: '',
      smartNameSelection: null
    },
    composerRef: { current: null },
    onComposerNodeChange: () => {},
    nameInputRef: { current: null },
    submitQuick: host.submitQuick,
    createDisabled: false,
    selectAddedProjectRepo: () => {},
    selectAddedProjectGroup: () => {}
  })
}))
vi.mock('@/components/new-workspace/composer/NewWorkspaceComposerCard', () => ({
  default: (props: {
    quickAgent: TuiAgent | null
    customAgentChoices?: readonly AgentPickerChoice[]
    customAgentLabel?: string
    onQuickAgentChange: (agent: TuiAgent | null) => void
    onCreate: () => void
  }) => (
    <>
      <button type="button" data-agent={props.customAgentLabel ?? ''} onClick={props.onCreate}>
        Create
      </button>
      {props.customAgentChoices?.map((choice) => (
        <button
          key={choice.id}
          type="button"
          data-default={choice.isDefault ? 'yes' : ''}
          onClick={choice.onSelect}
        >
          {choice.label}
        </button>
      ))}
      <button type="button" onClick={() => props.onQuickAgentChange('claude')}>
        Claude
      </button>
    </>
  )
}))
vi.mock('@/components/ui/dialog', () => {
  const Pass = ({ children }: { children?: React.ReactNode }) => <div>{children}</div>
  return {
    Dialog: Pass,
    DialogContent: Pass,
    DialogHeader: Pass,
    DialogTitle: Pass,
    DialogDescription: Pass
  }
})
vi.mock('../project-selection/use-composer-hosted-add-project', () => ({
  useComposerHostedAddProject: () => ({ addProjectOpen: false, nestedDialogCount: 0 })
}))

const { default: NewWorkspaceComposerModal } = await import('./NewWorkspaceComposerModal')

function useSettings(defaultCustomAcpAgent?: CustomAcpAgentId): void {
  useAppStore.setState({
    activeModal: 'new-workspace-composer',
    modalData: {},
    settings: {
      ...getDefaultSettings('/home'),
      defaultTuiAgent: null,
      disabledTuiAgents: [],
      customAcpAgents: [
        { id: 'custom-acp-evot', name: 'evot', command: 'evot-bridge', args: [], env: {} }
      ],
      ...(defaultCustomAcpAgent ? { defaultCustomAcpAgent } : {})
    }
  })
}

beforeEach(() => {
  host.folderTarget = false
  useSettings()
})

afterEach(() => {
  cleanup()
  useAppStore.setState(useAppStore.getInitialState(), true)
  vi.clearAllMocks()
})

async function create(): Promise<void> {
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Create' })))
}

it('creates the workspace with a picked custom agent as a chat, with no built-in launch choice', async () => {
  render(<NewWorkspaceComposerModal />)
  fireEvent.click(screen.getByRole('button', { name: 'evot (Chat)' }))
  expect(screen.getByRole('button', { name: 'Create' }).getAttribute('data-agent')).toBe(
    'evot (Chat)'
  )
  await create()
  expect(host.submitQuick).toHaveBeenCalledWith(
    'custom-acp-evot',
    expect.objectContaining({ setupOnly: false })
  )
  expect(host.submitQuick).not.toHaveBeenCalledWith(
    expect.anything(),
    expect.objectContaining({ launchChoice: expect.anything() })
  )
})

it("preselects this computer's custom default, and a built-in pick replaces it", async () => {
  useSettings('custom-acp-evot')
  render(<NewWorkspaceComposerModal />)
  expect(screen.getByRole('button', { name: 'evot (Chat)' }).getAttribute('data-default')).toBe(
    'yes'
  )
  expect(screen.getByRole('button', { name: 'Create' }).getAttribute('data-agent')).toBe(
    'evot (Chat)'
  )
  fireEvent.click(screen.getByRole('button', { name: 'Claude' }))
  await create()
  expect(host.submitQuick).toHaveBeenCalledWith('claude', expect.anything())
})

it('offers no custom agent for a folder workspace, which starts agent CLIs only', () => {
  host.folderTarget = true
  useSettings('custom-acp-evot')
  render(<NewWorkspaceComposerModal />)
  expect(screen.queryByRole('button', { name: 'evot (Chat)' })).toBeNull()
  expect(screen.getByRole('button', { name: 'Create' }).getAttribute('data-agent')).toBe('')
})
