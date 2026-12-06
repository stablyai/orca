import type { WorktreeCatalogObservation } from '../../../workspaces/catalog/repo-worktree-catalog-observation'
import type { RuntimeWorktreeScanResult } from './repo-worktree-resolution-scan'
import { dropRepeatedWorktreeRows } from './repeated-worktree-rows'
import { isCurrentWorktreeCatalogObservation } from '../../../workspaces/catalog/repo-worktree-catalog-owner'
import type { WorktreeInventoryOutcome } from '../../../../shared/worktree/catalog/worktree-catalog-coverage'

const resultByObservation = new WeakMap<WorktreeCatalogObservation, RuntimeWorktreeScanResult>()
const observationByResult = new WeakMap<RuntimeWorktreeScanResult, WorktreeCatalogObservation>()
const listingByResult = new WeakMap<RuntimeWorktreeScanResult, RuntimeWorktreeScanResult>()
const lineagePrunedObservations = new WeakSet<WorktreeCatalogObservation>()
const inventoryByResult = new WeakMap<RuntimeWorktreeScanResult, WorktreeInventoryOutcome>()

/** One stable runtime result per owner observation, so listing projections and git-run identity follow it. */
export function runtimeResultForObservation(
  observation: WorktreeCatalogObservation
): RuntimeWorktreeScanResult {
  const known = resultByObservation.get(observation)
  if (known) {
    return known
  }
  // Runtime never reports a confirmed-empty scan as success; preserve `trueEmpty` so transient failures stay distinct.
  const result: RuntimeWorktreeScanResult =
    observation.outcome.kind === 'rows'
      ? dropRepeatedWorktreeRows({ ok: true, worktrees: observation.outcome.worktrees })
      : observation.outcome.kind === 'true-empty'
        ? { ok: false, worktrees: [], trueEmpty: true }
        : { ok: false, worktrees: [] }
  resultByObservation.set(observation, result)
  observationByResult.set(result, observation)
  return result
}

export function rememberRuntimeWorktreeListing(
  result: RuntimeWorktreeScanResult,
  listing: RuntimeWorktreeScanResult
): void {
  const inventory = inventoryByResult.get(result)
  if (inventory) {
    inventoryByResult.set(listing, inventory)
  }
  const observation = observationByResult.get(result)
  if (observation) {
    listingByResult.set(result, listing)
    const source = resultByObservation.get(observation)
    if (source && source !== result) {
      listingByResult.set(source, listing)
    }
    observationByResult.set(listing, observation)
  }
}

/** One successful owner observation can be returned by several reads with different authority. */
export function withRuntimeWorktreeInventory(
  result: RuntimeWorktreeScanResult,
  inventory: WorktreeInventoryOutcome
): RuntimeWorktreeScanResult {
  const read = { ...result }
  const observation = observationByResult.get(result)
  if (observation) {
    observationByResult.set(read, observation)
  }
  inventoryByResult.set(read, inventory)
  return read
}

export function runtimeWorktreeInventory(
  result: RuntimeWorktreeScanResult
): WorktreeInventoryOutcome {
  return inventoryByResult.get(result) ?? 'unobserved'
}

export function runtimeWorktreeListingFor(
  result: RuntimeWorktreeScanResult
): RuntimeWorktreeScanResult | undefined {
  return listingByResult.get(result)
}

export function observationForRuntimeResult(
  result: RuntimeWorktreeScanResult
): WorktreeCatalogObservation | undefined {
  return observationByResult.get(result)
}

/** Lineage pruning runs once per new observation, with the generation its scan started under. */
export function claimRuntimeLineagePrune(
  result: RuntimeWorktreeScanResult
): { scanGeneration: number } | null {
  const observation = observationByResult.get(result)
  if (
    !observation ||
    lineagePrunedObservations.has(observation) ||
    !isCurrentWorktreeCatalogObservation(observation)
  ) {
    return null
  }
  lineagePrunedObservations.add(observation)
  return { scanGeneration: observation.generation }
}
