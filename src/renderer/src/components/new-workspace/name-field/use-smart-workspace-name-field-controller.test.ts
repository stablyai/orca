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
      crossRepoPrompt: null
    }
  }
}))

import { useSmartWorkspaceNameFieldController } from './use-smart-workspace-name-field-controller'

const pickedBranch: SmartWorkspaceNameSelection = { kind: 'branch', label: 'main' }

function renderController() {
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
      onGitHubItemSelect: vi.fn(),
      onBranchSelect: vi.fn(),
      onLinearIssueSelect: vi.fn(),
      selectedSource,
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
})
