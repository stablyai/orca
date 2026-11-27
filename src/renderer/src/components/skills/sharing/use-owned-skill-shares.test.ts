// @vitest-environment happy-dom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type {
  SkillCloudOperation,
  SkillCloudOwnedShare
} from '../../../../../shared/skills/sharing/skill-cloud-contract'
import { useOwnedSkillShares } from './use-owned-skill-shares'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

it('keeps a revoked share out of a refresh that started before the revoke completed', async () => {
  const revokedShare: SkillCloudOwnedShare = {
    id: 'revoked',
    url: 'https://example.com/revoked',
    packageId: 'skills',
    name: 'Skills',
    description: '',
    createdAt: '2026-01-01T00:00:00Z'
  }
  const activeShare: SkillCloudOwnedShare = {
    ...revokedShare,
    id: 'active',
    url: 'https://example.com/active'
  }
  const inventory: SkillCloudOperation<SkillCloudOwnedShare[]> = {
    status: 'ok',
    value: [revokedShare, activeShare]
  }
  const refresh = Promise.withResolvers<SkillCloudOperation<SkillCloudOwnedShare[]>>()
  vi.stubGlobal('api', {
    skills: {
      listOwnedShares: vi
        .fn()
        .mockResolvedValueOnce(inventory)
        .mockReturnValueOnce(refresh.promise),
      revokeShare: async (): Promise<SkillCloudOperation<void>> => ({
        status: 'ok',
        value: undefined
      })
    }
  })

  const { result } = renderHook(useOwnedSkillShares)
  await waitFor(() => expect(result.current.shares).toEqual([revokedShare, activeShare]))

  act(() => result.current.refresh())
  expect(result.current.loading).toBe(true)
  await act(() => result.current.revoke(revokedShare))
  expect(result.current.shares).toEqual([activeShare])

  await act(async () => refresh.resolve(inventory))
  expect(result.current.shares).toEqual([activeShare])
  expect(result.current.loading).toBe(false)
})
