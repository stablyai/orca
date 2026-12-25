// @vitest-environment happy-dom
import { useState } from 'react'
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SmartNameMode } from '../../../../../shared/new-workspace/smart-workspace-source-results'
import type { SmartWorkspaceNameSelection } from './smart-workspace-name-field-model'

vi.mock('./use-smart-workspace-name-field-actions', () => ({
  useSmartWorkspaceNameFieldActions: () => ({})
}))

vi.mock('../source-search/use-work-item-source-search', () => ({
  useWorkItemSourceSearch: ({ disabled = false }: { disabled?: boolean }) => {
    const [mode, setMode] = useState<SmartNameMode>('branches')
    return {
      mode,
      setMode,
      disabled,
      crossRepoPrompt: null,
      rows: [],
      jiraSource: { boundSourceContext: null }
    }
  }
}))

import { useSmartWorkspaceNameFieldController } from './use-smart-workspace-name-field-controller'
import { PendingWorkspaceEmojiShortcodes } from '@/lib/workspace/display/pending-workspace-emoji-shortcodes'
import { useAppStore } from '@/store'
import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { toRelayedWslHostEnvironmentId } from '../../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import type { PublicKnownRuntimeEnvironment } from '../../../../../shared/remote-runtime/host-catalog/runtime-environments'

const pickedBranch: SmartWorkspaceNameSelection = { kind: 'branch', label: 'main' }

const pendingEmojiShortcodes = new PendingWorkspaceEmojiShortcodes()

function renderController(jiraHostEnvironmentId?: string) {
  const onClearSelectedSource = vi.fn()
  const hook = renderHook(() => {
    const [selectedSource, setSelectedSource] = useState<SmartWorkspaceNameSelection | null>(
      pickedBranch
    )
    return useSmartWorkspaceNameFieldController({
      repos: [],
      repoId: 'repo-1',
      onRepoChange: vi.fn(),
      value: '',
      onValueChange: vi.fn(),
      pendingEmojiShortcodes,
      onGitHubItemSelect: vi.fn(),
      onBranchSelect: vi.fn(),
      onLinearIssueSelect: vi.fn(),
      selectedSource,
      jiraSourceContext: jiraHostEnvironmentId
        ? {
            kind: 'task-source',
            provider: 'jira',
            projectId: 'project-1',
            hostId: toRuntimeExecutionHostId(jiraHostEnvironmentId)
          }
        : null,
      onClearSelectedSource: () => {
        onClearSelectedSource()
        setSelectedSource(null)
      }
    })
  })
  return { ...hook, onClearSelectedSource }
}

afterEach(cleanup)

describe('useSmartWorkspaceNameFieldController', () => {
  it('clears the picked source and opens results when switching to another source tab', () => {
    const { result, onClearSelectedSource } = renderController()
    expect(result.current.mode).toBe('branches')
    expect(result.current.selectedSource).toEqual(pickedBranch)
    expect(result.current.open).toBe(false)

    act(() => result.current.handleModeChange('github'))

    expect(onClearSelectedSource).toHaveBeenCalledTimes(1)
    expect(result.current.selectedSource).toBeNull()
    expect(result.current.mode).toBe('github')
    expect(result.current.open).toBe(true)
  })

  it('clears the picked source without opening results when switching to text mode', () => {
    const { result, onClearSelectedSource } = renderController()

    act(() => result.current.handleModeChange('text'))

    expect(onClearSelectedSource).toHaveBeenCalledTimes(1)
    expect(result.current.selectedSource).toBeNull()
    expect(result.current.mode).toBe('text')
    expect(result.current.open).toBe(false)
  })

  it('names the paired machine whose Orca connects Jira for a relayed WSL host’s source', () => {
    const windows: Pick<PublicKnownRuntimeEnvironment, 'id' | 'name'> = {
      id: 'windows',
      name: 'Windows PC'
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the machine name lookup reads only id and name.
    useAppStore.setState({ runtimeEnvironments: [windows as PublicKnownRuntimeEnvironment] })
    const relayed = renderController(
      toRelayedWslHostEnvironmentId({
        pairedEnvironmentId: 'windows',
        hostEnvironmentId: 'wsl:Ubuntu'
      })
    )
    expect(relayed.result.current.jiraRelayedWslMachine).toBe('Windows PC')
    expect(renderController('windows').result.current.jiraRelayedWslMachine).toBeNull()
    useAppStore.setState({ runtimeEnvironments: [] })
  })
})
