// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { RepoHookSettings } from '#shared/workspace-setup/orca-yaml-hook-types'
import { applyHookSettingsChanges } from '#shared/workspace-setup/repo-hook-settings-defaults'
import {
  useRepositoryHookSettingsDraft,
  type SaveHookSettings
} from './use-repository-hook-settings-draft'

afterEach(() => vi.unstubAllGlobals())

it('keeps fields saved elsewhere, and its own edits until a save succeeds', async () => {
  vi.stubGlobal('api', { app: { onAutomaticUnload: () => () => {} } })
  let host: RepoHookSettings = {
    mode: 'auto',
    scripts: { setup: 'old', devcontainerCommands: ['imported'], archive: 'old archive' }
  }
  let refuse = true
  const save: SaveHookSettings = async (_settings, changes) => {
    if (refuse) {
      return false
    }
    host = applyHookSettingsChanges(host, changes)
    return true
  }
  const { result, rerender } = renderHook(
    (hookSettings: RepoHookSettings) =>
      useRepositoryHookSettingsDraft({
        repo: { hookSettings },
        repoHostIdentity: 'local r',
        onUpdateHookSettings: save,
        keepsFailedChanges: true
      }),
    { initialProps: host }
  )

  act(() => result.current.updateScriptDraft('setup', 'mine'))
  await act(async () => result.current.commitScriptDraft())
  // Saved by another window; this page has not heard of the second one.
  host = { ...host, setupRunPolicy: 'ask' }
  rerender(host)
  host = { ...host, scripts: { ...host.scripts, archive: 'theirs' } }
  refuse = false
  await act(async () =>
    result.current.updateHookSettingsPolicyDraft({ commandSourcePolicy: 'local-only' })
  )

  expect(host).toEqual({
    mode: 'auto',
    setupRunPolicy: 'ask',
    setupAgentStartupPolicy: 'start-immediately',
    commandSourcePolicy: 'local-only',
    scripts: { setup: 'mine', archive: 'theirs' }
  })

  host = { ...host, scripts: { ...host.scripts, setup: 'theirs' } }
  rerender(host)
  expect(result.current.hookSettingsDraft.scripts.setup).toBe('theirs')
})
