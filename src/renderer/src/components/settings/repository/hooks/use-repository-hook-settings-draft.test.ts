// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import type {
  HookSettingsChange,
  RepoHookSettings
} from '#shared/workspace-setup/orca-yaml-hook-types'
import { useRepositoryHookSettingsDraft } from './use-repository-hook-settings-draft'

vi.mock('@/app-shell/shutdown/use-save-before-window-close', () => ({
  useSaveBeforeWindowClose: () => {}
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

it('keeps a script whose save failed until it is saved, then shows what others store', async () => {
  const storing = (setup: string): { hookSettings: RepoHookSettings } => ({
    hookSettings: { mode: 'auto', scripts: { setup, archive: '' } }
  })
  const sent: HookSettingsChange[] = []
  let answer = (_saved: boolean): void => {}
  const onUpdateHookSettings = (
    _settings: unknown,
    change: HookSettingsChange
  ): Promise<boolean> => {
    sent.push(change)
    return new Promise((resolve) => {
      answer = resolve
    })
  }
  const { result, rerender } = renderHook(
    ({ repo }) =>
      useRepositoryHookSettingsDraft({ repo, repoHostIdentity: 'local', onUpdateHookSettings }),
    { initialProps: { repo: storing('stored') } }
  )
  const blur = (): void => act(() => result.current.commitScriptDraft())
  const shown = (): string => result.current.hookSettingsDraft.scripts.setup

  act(() => result.current.updateScriptDraft('setup', 'typed'))
  blur()
  rerender({ repo: storing('typed') })
  // The owner reads the stored settings back after a failed save.
  rerender({ repo: storing('stored') })
  await act(async () => answer(false))
  expect(shown()).toBe('typed')

  blur()
  rerender({ repo: storing('typed') })
  await act(async () => answer(true))
  blur()
  expect(sent).toEqual([{ setupScript: 'typed' }, { setupScript: 'typed' }])

  rerender({ repo: storing('from elsewhere') })
  expect(shown()).toBe('from elsewhere')

  act(() => result.current.updateScriptDraft('setup', 'typed again'))
  blur()
  rerender({ repo: storing('stored during the save') })
  expect(shown()).toBe('typed again')
  await act(async () => answer(true))
  expect(shown()).toBe('stored during the save')
})
