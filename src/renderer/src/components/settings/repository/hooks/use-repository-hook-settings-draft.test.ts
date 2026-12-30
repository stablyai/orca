// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import type {
  HookSettingsChange,
  RepoHookSettings
} from '#shared/workspace-setup/orca-yaml-hook-types'
import { useRepositoryHookSettingsDraft } from './use-repository-hook-settings-draft'

const closing = vi.hoisted(() => ({ save: async (): Promise<unknown> => undefined }))
vi.mock('@/app-shell/shutdown/use-save-before-window-close', () => ({
  useSaveBeforeWindowClose: (_draft: unknown, save: () => Promise<unknown>) => {
    closing.save = save
  }
}))

it('sends a script again when an older save of the same text is confirmed after a newer one left', async () => {
  const sent: HookSettingsChange[] = []
  const answer: ((saved: boolean) => void)[] = []
  const onUpdateHookSettings = (change: HookSettingsChange): Promise<boolean> => {
    sent.push(change)
    return new Promise((resolve) => answer.push(resolve))
  }
  const repo = {}
  const { result } = renderHook(() =>
    useRepositoryHookSettingsDraft({ repo, onUpdateHookSettings })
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
  const onUpdateHookSettings = (change: HookSettingsChange): Promise<boolean> => {
    sent.push(change)
    return new Promise((resolve) => {
      answer = resolve
    })
  }
  const { result, rerender } = renderHook(
    ({ repo }) => useRepositoryHookSettingsDraft({ repo, onUpdateHookSettings }),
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

it('keeps a script confirmed when a later save of a policy fails', async () => {
  const storing = (setup: string): { hookSettings: RepoHookSettings } => ({
    hookSettings: {
      mode: 'auto',
      setupRunPolicy: 'run-by-default',
      scripts: { setup, archive: '' }
    }
  })
  const sent: HookSettingsChange[] = []
  const answer: ((saved: boolean) => void)[] = []
  const onUpdateHookSettings = (change: HookSettingsChange): Promise<boolean> => {
    sent.push(change)
    return new Promise((resolve) => answer.push(resolve))
  }
  const { result, rerender, unmount } = renderHook(
    ({ repo }) => useRepositoryHookSettingsDraft({ repo, onUpdateHookSettings }),
    { initialProps: { repo: storing('') } }
  )
  act(() => result.current.updateScriptDraft('setup', 'mine'))
  act(() => result.current.commitScriptDraft())
  act(() => result.current.updateHookSettingsPolicyDraft({ setupRunPolicy: 'ask' }))
  rerender({ repo: storing('mine') })
  await act(async () => answer[0](true))
  await act(async () => answer[1](false))

  rerender({ repo: storing('from elsewhere') })
  expect(result.current.hookSettingsDraft).toMatchObject({
    setupRunPolicy: 'run-by-default',
    scripts: { setup: 'from elsewhere' }
  })
  // Leaving the page must not send the confirmed script over the newer one.
  unmount()
  expect(sent).toEqual([{ setupScript: 'mine' }, { setupRunPolicy: 'ask' }])
})

it('does not send a script again that was stored although its save failed', async () => {
  const storing = (setup: string): { hookSettings: RepoHookSettings } => ({
    hookSettings: { mode: 'auto', scripts: { setup, archive: '' } }
  })
  const sent: HookSettingsChange[] = []
  const onUpdateHookSettings = async (change: HookSettingsChange): Promise<boolean> => {
    sent.push(change)
    return false
  }
  const { result, rerender, unmount } = renderHook(
    ({ repo }) => useRepositoryHookSettingsDraft({ repo, onUpdateHookSettings }),
    { initialProps: { repo: storing('') } }
  )
  act(() => result.current.updateScriptDraft('setup', 'mine'))
  await act(async () => result.current.commitScriptDraft())
  rerender({ repo: storing('mine') })
  rerender({ repo: storing('from elsewhere') })
  expect(result.current.hookSettingsDraft.scripts.setup).toBe('from elsewhere')
  unmount()
  expect(sent).toEqual([{ setupScript: 'mine' }])
})

it('saves a script typed again while the window waits for an older save of the same text', async () => {
  const sent: HookSettingsChange[] = []
  const answer: ((saved: boolean) => void)[] = []
  const onUpdateHookSettings = (change: HookSettingsChange): Promise<boolean> => {
    sent.push(change)
    return new Promise((resolve) => answer.push(resolve))
  }
  const repo = {}
  const { result } = renderHook(() =>
    useRepositoryHookSettingsDraft({ repo, onUpdateHookSettings })
  )
  const type = (script: string): void =>
    act(() => result.current.updateScriptDraft('setup', script))
  type('first')
  let closed = false
  await act(async () => {
    void closing.save().then(() => {
      closed = true
    })
  })
  type('second')
  act(() => result.current.commitScriptDraft())
  type('first')
  await act(async () => answer[0](true))
  await act(async () => answer[1](true))
  expect(closed).toBe(false)
  await act(async () => answer[2](true))
  expect(closed).toBe(true)
  expect(sent.at(-1)).toEqual({ setupScript: 'first' })
})
