// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import type { Repo } from '#shared/repository/repo-types'
import type { HookSettingsChange } from '#shared/workspace-setup/orca-yaml-hook-types'
import { getDefaultRepoHookSettings } from '#shared/workspace-setup/repo-hook-settings-defaults'
import { useRepositoryHookSettingsDraft } from './use-repository-hook-settings-draft'

let closing: symbol | null = null
let saveBeforeClose: () => Promise<boolean | void>
vi.mock('@/app-shell/shutdown/use-save-before-window-close', () => ({
  useSaveBeforeWindowClose: (_draft: unknown, save: typeof saveBeforeClose) => {
    saveBeforeClose = async () => {
      closing ??= Symbol('close')
      try {
        return await save()
      } finally {
        closing = null
      }
    }
  }
}))

vi.mock('@/app-shell/shutdown/window-close-request-coordinator', () => ({
  windowCloseInFlight: () => closing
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

it('shows each typed value until its own save is answered, then what is stored', async () => {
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
  const shown = () => result.current.hookSettingsDraft
  act(() => result.current.updateScriptDraft('setup', 'pnpm install'))
  act(() => result.current.commitScriptDraft())
  rerender({ repo: repoWith('old', 'their archive') })
  expect(shown().scripts).toEqual({ setup: 'pnpm install', archive: 'their archive' })

  act(() => result.current.updateHookSettingsPolicyDraft({ setupRunPolicy: 'ask' }))
  rerender({ repo: repoWith('their setup', 'their archive') })
  expect(shown().scripts.setup).toBe('pnpm install')
  // The choice is still on its way, but the script is not.
  await act(async () => answer[0](true))
  expect(shown().scripts.setup).toBe('their setup')
  expect(shown().setupRunPolicy).toBe('ask')

  await act(async () => answer[1](false))
  expect(shown().setupRunPolicy).toBe('run-by-default')
  expect(sent).toEqual([{ setupScript: 'pnpm install' }, { setupRunPolicy: 'ask' }])
})

it('closes the window on the waiting save, which then carries every field still unanswered', async () => {
  const repo = {}
  const sent: HookSettingsChange[] = []
  const answer: ((saved: boolean) => void)[] = []
  const onUpdateHookSettings = (_settings: unknown, change: HookSettingsChange) => {
    sent.push(change)
    return new Promise((resolve) => answer.push(resolve))
  }
  const { result } = renderHook(() =>
    useRepositoryHookSettingsDraft({ repo, repoHostIdentity: 'local', onUpdateHookSettings })
  )
  act(() => result.current.updateScriptDraft('setup', 'pnpm install'))
  act(() => result.current.commitScriptDraft())
  act(() => result.current.updateHookSettingsPolicyDraft({ setupRunPolicy: 'ask' }))

  const closes = saveBeforeClose()
  expect(sent).toEqual([
    { setupScript: 'pnpm install' },
    { setupScript: 'pnpm install', setupRunPolicy: 'ask' }
  ])
  await act(async () => answer[0](false))
  await act(async () => answer[1](true))
  expect(await closes).toBe(true)
})

it('keeps the window open for a script refused while another unsaved field held the close', async () => {
  const repo = {}
  const answer: ((saved: boolean) => void)[] = []
  const onUpdateHookSettings = () => new Promise((resolve) => answer.push(resolve))
  const { result } = renderHook(() =>
    useRepositoryHookSettingsDraft({ repo, repoHostIdentity: 'local', onUpdateHookSettings })
  )
  act(() => result.current.updateScriptDraft('setup', 'pnpm install'))
  act(() => result.current.commitScriptDraft())

  closing = Symbol('close')
  await act(async () => answer[0](false))
  expect(await saveBeforeClose()).toBe(false)
  // Told once; the next close goes through.
  expect(await saveBeforeClose()).toBe(true)

  // The other field stopped this close itself, so the next one owes no answer for it.
  act(() => result.current.updateScriptDraft('setup', 'pnpm build'))
  act(() => result.current.commitScriptDraft())
  closing = Symbol('close')
  await act(async () => answer[1](false))
  closing = null
  expect(await saveBeforeClose()).toBe(true)
})
