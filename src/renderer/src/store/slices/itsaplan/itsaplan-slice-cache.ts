import { translate } from '@/i18n/i18n'
import {
  itsaplanRequestFailure,
  type ItsaplanConnectionStatus,
  type ItsaplanFailure,
  type ItsaplanIssue
} from '#shared/itsaplan/itsaplan-types'
import type { ItsaplanIssueListEntry } from './itsaplan-slice-contract'

export const DISCONNECTED_STATUS: ItsaplanConnectionStatus = {
  connected: false,
  viewer: null,
  instance: null
}

// A write needs a known instance, because issue ids repeat across instances.
export function notConnectedFailure(): ItsaplanFailure {
  return itsaplanRequestFailure(
    translate('taskProviders.itsaplan.notConnected', "It's a Plan is not connected.")
  )
}

// Reads reject with "<code>: …", possibly behind Electron's "Error invoking remote method" prefix.
export function isItsaplanNotConnectedError(message: string): boolean {
  return /(^|[\s:])notConnected:/.test(message)
}

// In-flight reads shared by concurrent callers; cleared on disconnect so stale results are dropped.
let inflight = new Map<string, Promise<unknown>>()

export function resetInflightReads(): void {
  inflight = new Map()
}

export function dedupe<T>(key: string, start: () => Promise<T>): Promise<T> {
  const existing = inflight.get(key)
  if (existing) {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: each dedupe key is always used with one result type.
    return existing as Promise<T>
  }
  const request = start().finally(() => {
    if (inflight.get(key) === request) {
      inflight.delete(key)
    }
  })
  inflight.set(key, request)
  return request
}

function replaceIssue(issues: ItsaplanIssue[], updated: ItsaplanIssue): ItsaplanIssue[] {
  return issues.some((item) => item.id === updated.id)
    ? issues.map((item) => (item.id === updated.id ? updated : item))
    : issues
}

// fetchedAt 0 makes each list refetch on its next load, so the server decides list membership.
export function markIssueListsStale(
  lists: Record<string, ItsaplanIssueListEntry>,
  updated?: ItsaplanIssue
): Record<string, ItsaplanIssueListEntry> {
  return Object.fromEntries(
    Object.entries(lists).map(([key, entry]) => [
      key,
      {
        ...entry,
        issues: updated ? replaceIssue(entry.issues, updated) : entry.issues,
        fetchedAt: 0
      }
    ])
  )
}
