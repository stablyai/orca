// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import type { HookSettingsChange } from '#shared/workspace-setup/orca-yaml-hook-types'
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
