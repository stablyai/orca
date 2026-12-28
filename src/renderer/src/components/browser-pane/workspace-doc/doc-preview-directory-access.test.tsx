// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { useDocPreviewDirectoryAccess } from './doc-preview-directory-access'

afterEach(cleanup)

it('keeps requests stable across renders while the directory queue is unchanged', () => {
  const grantId = 'a'.repeat(32)
  const reloadRef = { current: null }
  const { result, rerender } = renderHook(
    ({ currentGrant }: { currentGrant: string }) =>
      useDocPreviewDirectoryAccess({ grantId: currentGrant, reloadRef }),
    { initialProps: { currentGrant: grantId } }
  )
  const initial = result.current.requests
  rerender({ currentGrant: grantId })
  expect(result.current.requests).toBe(initial)

  act(() =>
    result.current.offer({
      grantId,
      relativePath: 'assets/logo.png',
      reason: 'authorization-required'
    })
  )
  const withRequest = result.current.requests
  expect(withRequest).toHaveLength(1)
  rerender({ currentGrant: grantId })
  expect(result.current.requests).toBe(withRequest)
})
