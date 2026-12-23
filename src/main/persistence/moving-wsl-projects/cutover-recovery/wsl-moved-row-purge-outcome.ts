/** How this run's last moved-row purge pass ended, for the daily WSL usage snapshot. */
export type WslMovedRowPurgeOutcome =
  | 'off'
  | 'unprovable'
  | 'nothing_retained'
  | 'state_unreadable'
  | 'registry_unreadable'
  | 'none'
  | 'purged'
  | 'failed'

let last: WslMovedRowPurgeOutcome | null = null

export function noteWslMovedRowPurgeOutcome(outcome: WslMovedRowPurgeOutcome): void {
  last = outcome
}

/** Null until a pass ran this launch. */
export function lastWslMovedRowPurgeOutcome(): WslMovedRowPurgeOutcome | null {
  return last
}
