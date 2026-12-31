// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { RepoHostTarget } from '#shared/repository/repo-host-identity'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { normalizeSourceControlAiSettings } from '#shared/source-control/ai/settings/source-control-ai-settings'
import type { RepoSourceControlAiOverrides } from '#shared/source-control/ai/settings/source-control-ai-settings-types'
import type { SourceControlAiRepoUpdate } from '#shared/source-control/ai/settings/source-control-ai-recipe-save'
import { useRepositorySourceControlAiGlobalUx } from './repository-source-control-ai-global-ux'

afterEach(cleanup)

const persistedWithCommitOverride: RepoSourceControlAiOverrides = {
  actionOverrides: {
    commitMessage: {
      commandInputTemplate: '{basePrompt}',
      agentArgs: '--base'
    }
  }
}
const settings: Pick<GlobalSettings, 'sourceControlAi' | 'commitMessageAi' | 'defaultTuiAgent'> = {
  sourceControlAi: undefined,
  commitMessageAi: undefined,
  defaultTuiAgent: null
}
const source = normalizeSourceControlAiSettings(undefined, undefined)
const updateRepo = vi.fn(async (_repoId: string, _updates: SourceControlAiRepoUpdate) => true)
const repo: RepoHostTarget = { id: 'repo-1', connectionId: null, executionHostId: 'local' }

function setup(
  onDraftDirtyChange: (dirty: boolean) => void,
  discardSignal: number,
  persistedRepoAi: RepoSourceControlAiOverrides = persistedWithCommitOverride
) {
  return renderHook(
    (props: { discardSignal: number }) =>
      useRepositorySourceControlAiGlobalUx({
        repo,
        persistedRepoAi,
        settings,
        source,
        updateRepo,
        onDraftDirtyChange,
        discardSignal: props.discardSignal
      }),
    { initialProps: { discardSignal } }
  )
}

it('reports a repository template draft and clears it when the Settings discard is approved', () => {
  const onDirty = vi.fn()
  const hook = setup(onDirty, 0)
  expect(onDirty).toHaveBeenLastCalledWith(false)

  act(() => hook.result.current.updateActionTemplate('commitMessage', 'edited {basePrompt}'))
  expect(hook.result.current.actionDirtyById.commitMessage).toBe(true)
  expect(onDirty).toHaveBeenLastCalledWith(true)

  hook.rerender({ discardSignal: 1 })
  expect(hook.result.current.actionDirtyById.commitMessage).toBe(false)
  expect(onDirty).toHaveBeenLastCalledWith(false)
})

it('does not report the blur-committed custom agent command as an unsaved draft', () => {
  const onDirty = vi.fn()
  const hook = setup(onDirty, 3, {})

  act(() => hook.result.current.updateCustomCommand('--flag value'))
  expect(hook.result.current.displayRepoAi.customAgentCommand).toBe('--flag value')
  expect(onDirty).toHaveBeenLastCalledWith(false)

  hook.rerender({ discardSignal: 4 })
  expect(onDirty).toHaveBeenLastCalledWith(false)
  expect(hook.result.current.displayRepoAi.customAgentCommand).toBe('--flag value')
})

it('keeps an explicit-Save action draft dirty alongside a custom command edit', () => {
  const onDirty = vi.fn()
  const hook = setup(onDirty, 0)

  act(() => hook.result.current.updateCustomCommand('--flag value'))
  expect(onDirty).toHaveBeenLastCalledWith(false)

  act(() => hook.result.current.updateActionTemplate('commitMessage', 'edited {basePrompt}'))
  expect(onDirty).toHaveBeenLastCalledWith(true)

  hook.rerender({ discardSignal: 1 })
  expect(hook.result.current.actionDirtyById.commitMessage).toBe(false)
  expect(onDirty).toHaveBeenLastCalledWith(false)
})

it('stops reporting dirty when the draft pane unmounts', () => {
  const onDirty = vi.fn()
  const hook = setup(onDirty, 0)

  act(() => hook.result.current.updateActionTemplate('commitMessage', 'edited {basePrompt}'))
  expect(onDirty).toHaveBeenLastCalledWith(true)

  hook.unmount()
  expect(onDirty).toHaveBeenLastCalledWith(false)
})
