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

function openHooks() {
  const stored = (setup: string): { hookSettings: RepoHookSettings } => ({
    hookSettings: { mode: 'auto', scripts: { setup, archive: '' } }
  })
  const sent: HookSettingsChange[] = []
  const answer: ((saved: boolean) => void)[] = []
  const onUpdateHookSettings = (
    _settings: unknown,
    change: HookSettingsChange
  ): Promise<boolean> => {
    sent.push(change)
    return new Promise((resolve) => answer.push(resolve))
  }
  const { result, rerender } = renderHook(
    ({ repo }) =>
      useRepositoryHookSettingsDraft({ repo, repoHostIdentity: 'local', onUpdateHookSettings }),
    { initialProps: { repo: stored('old') } }
  )
  return {
    sent,
    shown: () => result.current.shownScripts.setup,
    type: (script: string) => act(() => result.current.updateScriptDraft('setup', script)),
    blur: () => act(() => result.current.commitScriptDraft()),
    runByDefault: () =>
      act(() => result.current.updateHookSettingsPolicyDraft({ setupRunPolicy: 'run-by-default' })),
    leave: () => act(() => result.current.flushScriptDraftOnUnmount(null)),
    settle: (index: number, saved: boolean) => act(async () => answer[index](saved)),
    store: (setup: string) => rerender({ repo: stored(setup) })
  }
}

it('keeps a script whose save failed in the field without sending it over a newer one', async () => {
  const hooks = openHooks()
  hooks.type('typed')
  hooks.blur()
  await hooks.settle(0, false)
  hooks.store('old')
  expect(hooks.shown()).toBe('typed')
  hooks.blur()
  hooks.leave()
  expect(hooks.sent).toEqual([{ setupScript: 'typed' }])

  hooks.store('from elsewhere')
  expect(hooks.shown()).toBe('from elsewhere')
  hooks.runByDefault()
  expect(hooks.sent.at(-1)).toEqual({ setupRunPolicy: 'run-by-default' })
})

it('never switches on the stored script while the field shows another', async () => {
  const hooks = openHooks()
  hooks.type('typed')
  hooks.blur()
  hooks.runByDefault()
  const both = { setupScript: 'typed', setupRunPolicy: 'run-by-default' }
  expect(hooks.sent.at(-1)).toEqual(both)
  await hooks.settle(0, false)
  await hooks.settle(1, false)
  hooks.store('old')
  expect(hooks.shown()).toBe('typed')
  hooks.runByDefault()
  expect(hooks.sent.at(-1)).toEqual(both)
})

it('shows a script stored while the failed save was on its way and never sends the old text over it', async () => {
  const hooks = openHooks()
  hooks.type('typed')
  hooks.blur()
  hooks.store('from elsewhere')
  await hooks.settle(0, false)
  expect(hooks.shown()).toBe('from elsewhere')
  hooks.store('old')
  expect(hooks.shown()).toBe('old')
  hooks.runByDefault()
  expect(hooks.sent.at(-1)).toEqual({ setupRunPolicy: 'run-by-default' })
})
