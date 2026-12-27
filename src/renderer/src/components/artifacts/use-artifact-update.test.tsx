// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { ArtifactListItem } from '#shared/artifacts/artifacts'
import { useArtifactUpdate, type ArtifactUpdateMenu } from './use-artifact-update'
import { useArtifactPagination } from './useArtifactPagination'

const { rpc, auth } = vi.hoisted(() => ({
  rpc: vi.fn(),
  auth: {
    activeProfileId: 'a',
    configured: true,
    state: 'connected' as const,
    persistence: 'memory-only' as const
  }
}))
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({ callRuntimeRpc: rpc }))
vi.mock('@/store', () => ({ useAppStore: { getState: () => ({ orcaProfileAuthStatus: auth }) } }))
vi.mock('@/lib/confirmation/confirmation-dialog-context', () => ({
  useConfirmationDialog: () => async () => true
}))
vi.mock('@/i18n/use-translate', () => ({
  useTranslate: () => (_key: string, label: string) => label
}))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

afterEach(() => {
  cleanup()
  rpc.mockReset()
  auth.activeProfileId = 'a'
})

function row(slug: string, byteSize = 1): ArtifactListItem {
  const date = '2026-01-01T00:00:00Z'
  return {
    shareUrl: `https://example.invalid/${slug}`,
    artifact: {
      slug,
      byteSize,
      version: 1,
      title: slug,
      originalFileName: null,
      sourceContentType: 'text/html',
      renderedContentType: 'text/html',
      createdAt: date,
      updatedAt: date,
      expiresAt: date,
      deletedAt: null
    }
  }
}
const ok = (value: unknown) => ({ status: 'ok', value })
const refreshAuth = async () => {}
const first = row('first')
const second = row('second')
function useRows() {
  const page = useArtifactPagination(auth, refreshAuth)
  const update = useArtifactUpdate({
    accountIdentity: page.accountIdentity,
    blocked: false,
    replaceArtifact: page.replaceArtifact,
    deleteArtifacts: async () => true,
    restoreFocus: () => {}
  })
  return { ...page, ...update }
}

async function startUpdate(
  result: { current: { menu: ArtifactUpdateMenu } },
  item: ArtifactListItem,
  response: Promise<unknown>
) {
  rpc.mockResolvedValueOnce(
    ok({
      slug: item.artifact.slug,
      shareUrl: item.shareUrl,
      sourceKey: '/report.html',
      revision: 'revision'
    })
  )
  await act(async () => result.current.menu.onOpenChange(item, true))
  rpc.mockReturnValueOnce(response)
  await act(async () => result.current.menu.select(item))
}

it('keeps both pages and the next cursor when updating a second-page row', async () => {
  rpc.mockResolvedValueOnce(ok({ artifacts: [first], nextCursor: 'two' }))
  const { result } = renderHook(useRows)
  await act(async () => {})
  rpc.mockResolvedValueOnce(ok({ artifacts: [second], nextCursor: 'three' }))
  await act(() => result.current.loadMoreArtifacts())
  const updated = row('second', 12)
  await startUpdate(result, second, Promise.resolve(ok(updated)))
  expect(result.current.artifacts).toEqual([first, updated])
  expect(result.current.nextCursor).toBe('three')
})

it.each(['update', 'page'])(
  'keeps the updated row and next page when %s finishes first',
  async (firstDone) => {
    rpc.mockResolvedValueOnce(ok({ artifacts: [first], nextCursor: 'two' }))
    const { result } = renderHook(useRows)
    await act(async () => {})
    const update = Promise.withResolvers<unknown>()
    await startUpdate(result, first, update.promise)
    const page = Promise.withResolvers<unknown>()
    rpc.mockReturnValueOnce(page.promise)
    act(() => {
      void result.current.loadMoreArtifacts()
    })
    const updated = row('first', 12)
    const finishUpdate = () => act(async () => update.resolve(ok(updated)))
    const finishPage = () =>
      act(async () => page.resolve(ok({ artifacts: [first, second], nextCursor: 'three' })))
    if (firstDone === 'update') {
      await finishUpdate()
      expect(result.current.loadingMore).toBe(true)
      await finishPage()
    } else {
      await finishPage()
      await finishUpdate()
    }
    expect(result.current.artifacts).toEqual([updated, second])
    expect(result.current.nextCursor).toBe('three')
    expect(result.current.loadingMore).toBe(false)
  }
)

it('does not restore a deleted row from a pending page', async () => {
  rpc.mockResolvedValueOnce(ok({ artifacts: [first], nextCursor: 'two' }))
  const { result } = renderHook(useRows)
  await act(async () => {})
  const page = Promise.withResolvers<unknown>()
  rpc.mockReturnValueOnce(page.promise)
  act(() => {
    void result.current.loadMoreArtifacts()
  })
  const identity = result.current.accountIdentity
  if (!identity) {
    throw new Error('Expected a connected account')
  }
  act(() => result.current.removeArtifact(identity, 'first'))
  await act(async () => page.resolve(ok({ artifacts: [first, second] })))
  expect(result.current.artifacts).toEqual([])
  expect(result.current.nextCursor).toBe('two')
})

it('lets the new account mutate without the previous completion unlocking it', async () => {
  rpc.mockResolvedValueOnce(ok({ artifacts: [first] }))
  const { result, rerender } = renderHook(useRows)
  await act(async () => {})
  const old = Promise.withResolvers<unknown>()
  await startUpdate(result, first, old.promise)
  expect(result.current.mutating).toBe(true)
  auth.activeProfileId = 'b'
  rpc.mockResolvedValueOnce(ok({ artifacts: [second] }))
  await act(async () => rerender())
  expect(result.current.mutating).toBe(false)
  const current = Promise.withResolvers<unknown>()
  await startUpdate(result, second, current.promise)
  await act(async () => old.resolve(ok(first)))
  expect(result.current.mutating).toBe(true)
  expect(result.current.artifacts).toEqual([second])
  await act(async () => current.resolve(ok(row('second', 42))))
  expect(result.current.mutating).toBe(false)
  expect(result.current.artifacts).toEqual([row('second', 42)])
})
