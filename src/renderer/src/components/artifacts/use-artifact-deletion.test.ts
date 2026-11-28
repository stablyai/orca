// @vitest-environment happy-dom

import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ArtifactListItem } from '../../../../shared/artifacts/artifacts'
import { useArtifactDeletion } from './use-artifact-deletion'

const mocks = vi.hoisted(() => {
  // Every RPC in send order, so a duplicate send shows up as a second entry (a slug-keyed map would hide it).
  const calls: { slug: string; settle: (status: 'ok' | 'failed') => void }[] = []
  const state = { settings: { skipDeleteArtifactConfirm: true }, orcaProfileAuthStatus: {} }
  const confirm = vi.fn((_options: { description: string; dontAskAgain?: unknown }) =>
    Promise.resolve(true)
  )
  return { calls, state, confirm }
})

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: (_runtime: unknown, _method: string, params: { id: string }) =>
    new Promise((resolve) =>
      mocks.calls.push({ slug: params.id, settle: (status) => resolve({ status }) })
    )
}))
vi.mock('@/components/dismiss/confirmation/confirmation-dialog-context', () => ({
  useConfirmationDialog: () => mocks.confirm
}))
vi.mock('@/components/dismiss/confirmation/confirmation-skip-preference', () => ({
  persistConfirmationSkipPreference: () => {}
}))
vi.mock('@/store', () => {
  const useAppStore = (selector: (state: unknown) => unknown) =>
    selector({
      ...mocks.state,
      updateSettings: () => {},
      openSettingsPage: () => {},
      openSettingsTarget: () => {}
    })
  useAppStore.getState = () => mocks.state
  return { useAppStore }
})
vi.mock('@/i18n/use-translate', () => ({
  useTranslate: () => (_key: string, fallback: string, values?: Record<string, unknown>) =>
    fallback.replace(/\{\{(\w+)\}\}/g, (_match, name: string) => String(values?.[name] ?? ''))
}))
vi.mock('./useArtifactPagination', () => ({
  artifactAccountIdentity: () => 'account-1'
}))

function item(slug: string): ArtifactListItem {
  return {
    shareUrl: `https://example.com/a/${slug}`,
    artifact: {
      version: 1,
      slug,
      title: `Sample ${slug}`,
      originalFileName: null,
      sourceContentType: 'text/markdown',
      renderedContentType: 'text/html',
      createdAt: '2026-06-01T00:00:00.000Z',
      updatedAt: '2026-06-01T00:00:00.000Z',
      expiresAt: '2026-07-01T00:00:00.000Z',
      byteSize: 1,
      deletedAt: null
    }
  }
}

const sent = (): string[] => mocks.calls.map(({ slug }) => slug)
const settle = (slug: string, status: 'ok' | 'failed'): void =>
  mocks.calls.find((call) => call.slug === slug)?.settle(status)

// Lets the awaited confirm and each RPC continuation run.
const flush = async (): Promise<void> => {
  await act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)))
}

function renderDeletion() {
  const removeArtifact = vi.fn()
  // A real state slot, so updater calls (clear only this hook's own error) are exercised.
  const errorState: { current: string | null } = { current: null }
  const setError = vi.fn((next: string | null | ((current: string | null) => string | null)) => {
    errorState.current = typeof next === 'function' ? next(errorState.current) : next
  })
  const hook = renderHook(
    ({ accountIdentity }) =>
      useArtifactDeletion({
        accountIdentity,
        refreshAuth: () => Promise.resolve(),
        removeArtifact,
        setError
      }),
    { initialProps: { accountIdentity: 'account-1' } }
  )
  return { ...hook, removeArtifact, setError, errorState }
}

beforeEach(() => {
  mocks.calls.length = 0
  mocks.confirm.mockClear()
  mocks.state.settings.skipDeleteArtifactConfirm = true
})
afterEach(() => cleanup())

describe('useArtifactDeletion one operation at a time', () => {
  it('sends each slug once when Delete is invoked twice in the same render', async () => {
    const { result } = renderDeletion()
    const { deleteArtifacts } = result.current
    // Two bulk invocations from one render: both await their confirm, then only the first reserves.
    void act(() => {
      void deleteArtifacts([item('A'), item('B')])
      void deleteArtifacts([item('A'), item('B')])
    })
    await flush()
    settle('A', 'ok')
    await flush()
    settle('B', 'ok')
    await flush()
    expect(sent()).toEqual(['A', 'B'])
  })

  it('sends a single row once when it is invoked twice with the confirm skipped', async () => {
    const { result } = renderDeletion()
    const { deleteArtifacts } = result.current
    void act(() => {
      void deleteArtifacts([item('A')])
      void deleteArtifacts([item('A')])
    })
    await flush()
    settle('A', 'ok')
    await flush()
    expect(sent()).toEqual(['A'])
    expect(mocks.confirm).not.toHaveBeenCalled()
  })

  it('keeps Delete disabled for the whole batch and ignores a second delete until it settles', async () => {
    const { result, removeArtifact } = renderDeletion()
    expect(result.current.deleteBusy).toBe(false)
    void act(() => void result.current.deleteArtifacts([item('A'), item('B')]))
    await flush()
    expect(result.current.deleteBusy).toBe(true)

    void act(() => void result.current.deleteArtifacts([item('C')]))
    await flush()
    settle('A', 'ok')
    await flush()
    // Still busy between rows, and C was never sent.
    expect(result.current.deleteBusy).toBe(true)
    settle('B', 'ok')
    await flush()
    expect(sent()).toEqual(['A', 'B'])
    expect(removeArtifact).not.toHaveBeenCalledWith('account-1', 'C')
    expect(result.current.deleteBusy).toBe(false)
    expect(result.current.deletingSlugs.size).toBe(0)
  })

  it('drops a second Delete while the first confirm is open, so an accepted confirm sends once', async () => {
    mocks.state.settings.skipDeleteArtifactConfirm = false
    let accept: (value: boolean) => void = () => {}
    mocks.confirm.mockImplementationOnce(
      () => new Promise<boolean>((resolve) => (accept = resolve))
    )
    const { result } = renderDeletion()
    void act(() => void result.current.deleteArtifacts([item('A')]))
    await flush()
    void act(() => void result.current.deleteArtifacts([item('A')]))
    await flush()
    expect(mocks.confirm).toHaveBeenCalledTimes(1)

    accept(true)
    await flush()
    settle('A', 'ok')
    await flush()
    expect(sent()).toEqual(['A'])
    expect(result.current.deleteBusy).toBe(false)
  })

  it('releases its reservation when the confirm is cancelled, so the next Delete runs', async () => {
    mocks.state.settings.skipDeleteArtifactConfirm = false
    mocks.confirm.mockImplementationOnce(() => Promise.resolve(false))
    const { result } = renderDeletion()
    void act(() => void result.current.deleteArtifacts([item('A')]))
    await flush()
    expect(sent()).toEqual([])
    expect(result.current.deleteBusy).toBe(false)

    void act(() => void result.current.deleteArtifacts([item('A')]))
    await flush()
    settle('A', 'ok')
    await flush()
    expect(sent()).toEqual(['A'])
  })

  it('confirms two checked rows even when the single-artifact confirm is skipped', async () => {
    const { result } = renderDeletion()
    void act(() => void result.current.deleteArtifacts([item('A'), item('B')]))
    await flush()
    expect(mocks.confirm).toHaveBeenCalledTimes(1)
    const [options] = mocks.confirm.mock.calls[0]
    expect(options.description).toContain('2 artifacts')
    // A bulk confirm never offers "Don't ask again".
    expect(options.dontAskAgain).toBeUndefined()
  })
})

describe('useArtifactDeletion announcements and errors', () => {
  it('announces each batch once, from its own deleted count', async () => {
    const { result } = renderDeletion()
    void act(() => void result.current.deleteArtifacts([item('A'), item('B')]))
    await flush()
    expect(result.current.deletedAnnouncement).toBeNull()

    settle('A', 'ok')
    await flush()
    // Mid-batch: nothing announced yet.
    expect(result.current.deletedAnnouncement).toBeNull()

    settle('B', 'ok')
    await flush()
    expect(result.current.deletedAnnouncement).toEqual(
      expect.objectContaining({ count: 2, seq: 1 })
    )
  })

  it('announces only what was deleted when the batch stops on a failure', async () => {
    const { result, setError } = renderDeletion()
    void act(() => void result.current.deleteArtifacts([item('A'), item('B'), item('C')]))
    await flush()
    settle('A', 'ok')
    await flush()
    settle('B', 'failed')
    await flush()
    expect(sent()).toEqual(['A', 'B'])
    expect(result.current.deletedAnnouncement?.count).toBe(1)
    expect(setError).toHaveBeenCalledTimes(1)
    expect(result.current.deleteBusy).toBe(false)
  })

  it('drops the announcement on an account switch, so switching back does not re-read it', async () => {
    const { result, rerender } = renderDeletion()
    void act(() => void result.current.deleteArtifacts([item('A')]))
    await flush()
    settle('A', 'ok')
    await flush()
    expect(result.current.deletedAnnouncement?.count).toBe(1)

    rerender({ accountIdentity: 'account-2' })
    expect(result.current.deletedAnnouncement).toBeNull()
    rerender({ accountIdentity: 'account-1' })
    expect(result.current.deletedAnnouncement).toBeNull()
  })

  it('clears its own error when the delete is retried, so a repeat failure is set again', async () => {
    const { result, errorState } = renderDeletion()
    void act(() => void result.current.deleteArtifacts([item('A')]))
    await flush()
    settle('A', 'failed')
    await flush()
    expect(errorState.current).toBe('Could not delete the artifact.')

    mocks.calls.length = 0
    void act(() => void result.current.deleteArtifacts([item('A')]))
    await flush()
    expect(errorState.current).toBeNull()
    settle('A', 'failed')
    await flush()
    expect(errorState.current).toBe('Could not delete the artifact.')
  })

  it('leaves a load error in place when a delete starts', async () => {
    const { result, setError, errorState } = renderDeletion()
    void act(() => void result.current.deleteArtifacts([item('A')]))
    await flush()
    settle('A', 'failed')
    await flush()
    // The page's own load error replaces the delete error.
    act(() => setError('Could not load artifacts.'))

    void act(() => void result.current.deleteArtifacts([item('B')]))
    await flush()
    expect(errorState.current).toBe('Could not load artifacts.')
  })
})
