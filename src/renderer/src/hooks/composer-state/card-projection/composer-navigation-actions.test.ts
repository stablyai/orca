// @vitest-environment happy-dom
// The composer's Jira "Settings" link switched servers to the source's host first. For a project
// on a relayed WSL host that switch always failed ("Failed to switch servers"), and no Settings
// here could connect that host's Jira anyway. The link is now withheld for such a source.
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { toRelayedWslHostEnvironmentId } from '../../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import type { TaskSourceContext } from '../../../../../shared/work-items/task-source-context'
import { useComposerNavigationActions } from './composer-navigation-actions'

function renderActions(environmentId: string) {
  const deps = {
    setActiveRuntimeEnvironmentPreference: vi.fn(async () => true),
    openSettingsTarget: vi.fn(),
    openSettingsPage: vi.fn(),
    closeModal: vi.fn()
  }
  const jiraSource: TaskSourceContext = {
    kind: 'task-source',
    provider: 'jira',
    projectId: 'project-1',
    hostId: toRuntimeExecutionHostId(environmentId)
  }
  const { result } = renderHook(() =>
    useComposerNavigationActions({
      ...deps,
      creating: false,
      folderPathStatusBlocksCreate: false,
      folderTargetRequiresConnection: false,
      selectedProjectGroup: null,
      smartNameJiraSourceContext: jiraSource,
      sourceIntentBlocksCreate: false
    })
  )
  return { result, deps }
}

afterEach(cleanup)

describe('the composer’s Jira settings link', () => {
  it('is withheld for a source on a relayed WSL host, so no server switch is attempted', () => {
    const relayedId = toRelayedWslHostEnvironmentId({
      pairedEnvironmentId: 'windows',
      hostEnvironmentId: 'wsl:Ubuntu'
    })
    const { result, deps } = renderActions(relayedId)
    expect(result.current.handleOpenJiraSettings).toBeUndefined()
    expect(deps.setActiveRuntimeEnvironmentPreference).not.toHaveBeenCalled()
  })

  it('switches to a saved server, then opens Integrations, as before', async () => {
    const { result, deps } = renderActions('server-1')
    await act(async () => result.current.handleOpenJiraSettings?.())
    expect(deps.setActiveRuntimeEnvironmentPreference).toHaveBeenCalledWith('server-1')
    expect(deps.openSettingsTarget).toHaveBeenCalledWith({ pane: 'integrations', repoId: null })
    expect(deps.openSettingsPage).toHaveBeenCalled()
  })
})
