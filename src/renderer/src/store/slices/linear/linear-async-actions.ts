import { createLinearConnectionActions } from './linear-slice-connection-actions'
import { createLinearCustomViewDetailActions } from './linear-custom-view-detail-actions'
import { createLinearCustomViewProjectActions } from './linear-custom-view-project-actions'
import { createLinearProjectDetailActions } from './linear-project-detail-actions'
import { createLinearStatusActions } from './linear-slice-status-actions'
import type { LinearSliceGet, LinearSliceSet } from './linear-slice-contract'

// Promise-only Linear actions; linear.ts loads this chunk on first call instead of at boot.
export function createLinearAsyncActions(set: LinearSliceSet, get: LinearSliceGet) {
  return {
    ...createLinearStatusActions(set, get),
    ...createLinearConnectionActions(set, get),
    ...createLinearProjectDetailActions(set, get),
    ...createLinearCustomViewDetailActions(set, get),
    ...createLinearCustomViewProjectActions(set, get)
  }
}
