import { describe, expect, it } from 'vitest'
import {
  SPACE_RECLAIM_PLAN_MAX_AGE_MS,
  rememberSpaceReclaimPlans,
  takeSpaceReclaimPlan,
  type SpaceReclaimPlan
} from './space-reclaim-plan'

function folderPlan(idleDays: number): SpaceReclaimPlan {
  return {
    candidate: {
      id: 'folder:/w/old',
      group: 'stray-folder',
      reason: 'not-a-worktree',
      action: 'remove-unmanaged',
      path: '/w/old',
      displayName: 'old',
      sizeBytes: 1,
      idleDays
    },
    removal: { kind: 'folder', path: '/w/old', root: '/w', idleDays }
  }
}

describe('space reclaim plans', () => {
  it('applies the plan of the scan the person saw, not a later scan by someone else', () => {
    const at = 1_000_000
    const seen = rememberSpaceReclaimPlans([folderPlan(30)], at)
    const later = rememberSpaceReclaimPlans([folderPlan(1)], at + 1)
    expect(takeSpaceReclaimPlan(seen, 'folder:/w/old', at + 2)?.removal).toMatchObject({
      idleDays: 30
    })
    expect(takeSpaceReclaimPlan(seen, 'folder:/w/old', at + 2)).toBeNull()
    expect(takeSpaceReclaimPlan('made-up', 'folder:/w/old', at + 2)).toBeNull()
    expect(
      takeSpaceReclaimPlan(later, 'folder:/w/old', at + 1 + SPACE_RECLAIM_PLAN_MAX_AGE_MS + 1)
    ).toBeNull()
  })
})
