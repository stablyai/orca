// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import type {
  ArtifactCloudOperation,
  ArtifactListItem,
  ArtifactListPage
} from '../../../../shared/artifacts/artifacts'
import type { OrcaProfileAuthStatus } from '../../../../shared/orca-profiles/orca-profiles'
import { useAppStore } from '@/store'
import { useArtifactPagination } from './useArtifactPagination'

type ListResult = ArtifactCloudOperation<ArtifactListPage>

function item(slug: string): ArtifactListItem {
  return {
    artifact: {
      version: 1,
      slug,
      title: slug,
      originalFileName: null,
      sourceContentType: 'text/html',
      renderedContentType: 'text/html',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      expiresAt: '2027-01-01T00:00:00.000Z',
      byteSize: 1,
      deletedAt: null
    },
    shareUrl: `https://example.test/${slug}`
  }
}

function page(slug: string, nextCursor?: string): ListResult {
  return { status: 'ok', value: { artifacts: [item(slug)], ...(nextCursor ? { nextCursor } : {}) } }
}

const refreshedFirstPage = Promise.withResolvers<ListResult>()
const staleThirdPage = Promise.withResolvers<ListResult>()
let firstPageCalls = 0

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: (_runtime: unknown, _method: string, params: { cursor?: string }) => {
    if (params.cursor === 'c1') {
      return Promise.resolve(page('B', 'c2'))
    }
    if (params.cursor === 'c2') {
      return staleThirdPage.promise
    }
    firstPageCalls += 1
    return firstPageCalls === 1 ? Promise.resolve(page('A', 'c1')) : refreshedFirstPage.promise
  }
}))

it('does not append a stale later page while refreshing the first page', async () => {
  const authStatus: OrcaProfileAuthStatus = {
    activeProfileId: 'profile',
    configured: true,
    state: 'connected',
    persistence: 'memory-only'
  }
  useAppStore.setState({ orcaProfileAuthStatus: authStatus })
  const refreshAuth = vi.fn(() => Promise.resolve())
  const { result } = renderHook(() => useArtifactPagination(authStatus, refreshAuth))
  const slugs = (): string[] => result.current.artifacts.map(({ artifact }) => artifact.slug)

  await act(async () => {})
  await act(() => result.current.loadMoreArtifacts())
  expect(slugs()).toEqual(['A', 'B'])

  let refresh: Promise<void> = Promise.resolve()
  act(() => {
    refresh = result.current.loadArtifacts()
  })
  expect(result.current.loading).toBe(true)
  let staleLoadMore: Promise<void> = Promise.resolve()
  act(() => {
    staleLoadMore = result.current.loadMoreArtifacts()
  })
  await act(async () => {
    refreshedFirstPage.resolve(page('A', 'c1'))
    await refresh
  })
  await act(async () => {
    staleThirdPage.resolve(page('C'))
    await staleLoadMore
  })
  expect(slugs()).toEqual(['A'])
  expect(result.current.nextCursor).toBe('c1')

  await act(() => result.current.loadMoreArtifacts())
  expect(slugs()).toEqual(['A', 'B'])
})
