// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import type { HookSettingsChange } from '#shared/workspace-setup/orca-yaml-hook-types'
import { useRepositoryHookSettingsDraft } from './use-repository-hook-settings-draft'

let saveBeforeClose: () => Promise<boolean | void>
vi.mock('@/app-shell/shutdown/use-save-before-window-close', () => ({
  useSaveBeforeWindowClose: (_draft: unknown, save: typeof saveBeforeClose) => {
    saveBeforeClose = save
  }
}))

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
