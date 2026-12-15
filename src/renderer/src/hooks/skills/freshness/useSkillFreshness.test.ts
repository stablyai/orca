// @vitest-environment happy-dom
import { cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  planBundledSkillsOnTarget: vi.fn()
}))

vi.mock('@/runtime/skills/bundled/runtime-bundled-skills-client', () => ({
  planBundledSkillsOnTarget: mocks.planBundledSkillsOnTarget
}))

import { useSkillFreshness } from './useSkillFreshness'

const PLAN_WRAPPER =
  "Error invoking remote method 'skills:bundledPlan': Error: EACCES: permission denied, open '/home/u/.orca/skills'"

describe('useSkillFreshness IPC error detail', () => {
  afterEach(() => {
    cleanup()
    vi.clearAllMocks()
  })

  it('shows the check failure without the Electron IPC wrapper', async () => {
    mocks.planBundledSkillsOnTarget.mockRejectedValue(new Error(PLAN_WRAPPER))
    const { result } = renderHook(() => useSkillFreshness({ kind: 'local' }))

    await waitFor(() =>
      expect(result.current.error).toBe("EACCES: permission denied, open '/home/u/.orca/skills'")
    )
  })
})
