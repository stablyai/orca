import { createLinearConnectionActions } from './linear-slice-connection-actions'
import { createLinearCustomViewDetailActions } from './linear-custom-view-detail-actions'
import { createLinearCustomViewProjectActions } from './linear-custom-view-project-actions'
import { createLinearProjectDetailActions } from './linear-project-detail-actions'
import type { AppStoreGet, AppStoreSet } from '../../types'

// Promise-only Linear actions; linear.ts loads this chunk on first call instead of at boot.
export function createLinearAsyncActions(set: AppStoreSet, get: AppStoreGet) {
  return {
    ...createLinearConnectionActions(set, get),
    ...createLinearProjectDetailActions(set, get),
    ...createLinearCustomViewDetailActions(set, get),
    ...createLinearCustomViewProjectActions(set, get)
  }
}
