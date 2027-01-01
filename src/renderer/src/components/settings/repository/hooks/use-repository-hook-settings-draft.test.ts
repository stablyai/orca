// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import type { Repo } from '#shared/repository/repo-types'
import type { HookSettingsChange } from '#shared/workspace-setup/orca-yaml-hook-types'
import { getDefaultRepoHookSettings } from '#shared/workspace-setup/repo-hook-settings-defaults'
import { useRepositoryHookSettingsDraft } from './use-repository-hook-settings-draft'

let saveBeforeClose: () => Promise<boolean | void>
vi.mock('@/app-shell/shutdown/use-save-before-window-close', () => ({
  useSaveBeforeWindowClose: (_draft: unknown, save: typeof saveBeforeClose) => {
    saveBeforeClose = save
  }
}))

const repoWith = (setup: string, archive: string): Pick<Repo, 'hookSettings'> => ({
  hookSettings: { ...getDefaultRepoHookSettings(), scripts: { setup, archive } }
})

it('sends a script again when an older save of the same text is confirmed after a newer one left', async () => {
  const sent: HookSettingsChange[] = []
  const answer: ((saved: boolean) => void)[] = []
  const onUpdateHookSettings = (
    _settings: unknown,
    change: HookSettingsChange
  ): Promise<boolean> => {
    sent.push(change)
    return new Promise((resolve) => answer.push(resolve))
  }
  const repo = {}
  const { result } = renderHook(() =>
    useRepositoryHookSettingsDraft({ repo, repoHostIdentity: 'local', onUpdateHookSettings })
  )
  const type = (script: string): void =>
    act(() => result.current.updateScriptDraft('setup', script))
  const save = (): void => act(() => result.current.commitScriptDraft())

  type('first')
  save()
  type('second')
  save()
  type('first')
  await act(async () => answer[0](true))
  save()

  expect(sent).toEqual([
    { setupScript: 'first' },
    { setupScript: 'second' },
    { setupScript: 'first' }
  ])
})

it('stops one window close when its save fails, and hands over the typed script', async () => {
  const repo = {}
  const onSaveFailed = vi.fn()
  const onUpdateHookSettings = async (): Promise<boolean> => false
  const { result } = renderHook(() =>
    useRepositoryHookSettingsDraft({
      repo,
      repoHostIdentity: 'local',
      onUpdateHookSettings,
      onSaveFailed
    })
  )
  const close = (): Promise<boolean | void> => act(async () => saveBeforeClose())

  act(() => result.current.updateScriptDraft('archive', './teardown.sh'))
  expect(await close()).toBe(false)
  expect(onSaveFailed.mock.calls).toEqual([[{ archiveScript: './teardown.sh' }]])
  // An unreachable host must not trap a quit.
  expect(await close()).toBe(true)
})

it('keeps showing and editing a script while its save is out, and sends only what was edited since', async () => {
  const sent: HookSettingsChange[] = []
  const answer: ((saved: boolean) => void)[] = []
  // One function: an answer alone must bring the stored settings back.
  const onUpdateHookSettings = (_settings: unknown, change: HookSettingsChange) => {
    sent.push(change)
    return new Promise((resolve) => answer.push(resolve))
  }
  const { result, rerender } = renderHook(
    ({ repo }) =>
      useRepositoryHookSettingsDraft({ repo, repoHostIdentity: 'local', onUpdateHookSettings }),
    { initialProps: { repo: repoWith('old', 'old archive') } }
  )
  act(() => result.current.updateScriptDraft('setup', 'pnpm install'))
  act(() => result.current.commitScriptDraft())

  rerender({ repo: repoWith('old', 'their archive') })
  expect(result.current.hookSettingsDraft.scripts).toEqual({
    setup: 'pnpm install',
    archive: 'their archive'
  })

  act(() => result.current.updateHookSettingsPolicyDraft({ setupRunPolicy: 'ask' }))
  rerender({ repo: repoWith('someone else’s', 'their archive') })
  await act(async () => answer[0](true))
  await act(async () => answer[1](true))

  expect(sent).toEqual([{ setupScript: 'pnpm install' }, { setupRunPolicy: 'ask' }])
  expect(result.current.hookSettingsDraft.scripts.setup).toBe('someone else’s')
})
