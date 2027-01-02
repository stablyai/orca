import { expect, it } from 'vitest'
import { shouldDeleteWorkspaceBranch } from './should-delete-workspace-branch'

const NO_ROW = undefined
const UNSET = {}
const KEEP = { preserveBranchOnDelete: true }
const DELETE = { preserveBranchOnDelete: false }

it.each([
  { requested: undefined, meta: NO_ROW, deletes: true },
  { requested: undefined, meta: UNSET, deletes: true },
  { requested: undefined, meta: KEEP, deletes: false },
  { requested: undefined, meta: DELETE, deletes: true },
  { requested: true, meta: NO_ROW, deletes: true },
  { requested: true, meta: UNSET, deletes: true },
  { requested: true, meta: KEEP, deletes: true },
  { requested: true, meta: DELETE, deletes: true },
  { requested: false, meta: NO_ROW, deletes: false },
  { requested: false, meta: UNSET, deletes: false },
  { requested: false, meta: KEEP, deletes: false },
  { requested: false, meta: DELETE, deletes: false }
])('requested $requested with $meta deletes the branch: $deletes', (c) => {
  expect(shouldDeleteWorkspaceBranch(c.meta, c.requested)).toBe(c.deletes)
})
