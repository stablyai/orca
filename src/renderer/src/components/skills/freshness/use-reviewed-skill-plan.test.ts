// @vitest-environment happy-dom
import { cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { BundledSkillPlan } from '../../../../../shared/skills/bundled/bundled-skill-plan'

const mocks = vi.hoisted(() => ({
  planBundledSkillsOnTarget: vi.fn()
}))

vi.mock('@/runtime/skills/bundled/runtime-bundled-skills-client', () => ({
  planBundledSkillsOnTarget: mocks.planBundledSkillsOnTarget
}))

import { useReviewedSkillPlan } from './use-reviewed-skill-plan'

const PLAN_WRAPPER =
  "Error invoking remote method 'skills:bundledPlan': Error: EACCES: permission denied, open '/home/u/.agents/skills/orca'"

const SHARED_PLAN: BundledSkillPlan = {
  scope: 'global',
  homeDirectory: '/home/u',
  skills: [],
  planDigest: 'digest'
}

describe('useReviewedSkillPlan IPC error detail', () => {
  afterEach(() => {
    cleanup()
    vi.clearAllMocks()
  })

  it('shows the forced replan failure without the Electron IPC wrapper', async () => {
    mocks.planBundledSkillsOnTarget.mockRejectedValue(new Error(PLAN_WRAPPER))
    const force = ['/home/u/.agents/skills/orca']
    const { result } = renderHook(() => useReviewedSkillPlan({ kind: 'local' }, SHARED_PLAN, force))

    await waitFor(() =>
      expect(result.current.error).toBe(
        "EACCES: permission denied, open '/home/u/.agents/skills/orca'"
      )
    )
    expect(mocks.planBundledSkillsOnTarget).toHaveBeenCalledWith({ kind: 'local' }, { force })
  })
})
