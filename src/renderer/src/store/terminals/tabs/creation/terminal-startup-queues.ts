import { replaceRecordEntries } from '@/store/record-transitions/keyed-record-transitions'
import { createNonSecureContextUuid as createBrowserUuid } from '../../../../../../shared/identifiers/non-secure-context-uuid'
import type { TerminalSlice } from '../../terminal-state'
import type { AppStoreGet, AppStoreSet } from '../../../types'

type TabStartupCommand = TerminalSlice['pendingStartupByTabId'][string]

export function normalizeTabStartupCommand(startup: TabStartupCommand): TabStartupCommand {
  // Why: launchToken is only meaningful for tracked launch-config reuse; plain startup commands must not mint a synthetic token.
  const launchToken = startup.launchConfig
    ? (startup.launchToken ?? createBrowserUuid())
    : undefined
  return {
    ...startup,
    ...(launchToken ? { launchToken } : {})
  }
}

type TakeOnceRecordName =
  | 'pendingInitialCwdByTabId'
  | 'pendingIssueCommandSplitByTabId'
  | 'pendingSnapshotByPtyId'
  | 'pendingColdRestoreByPtyId'
type TakeOnceValues = { [K in TakeOnceRecordName]: TerminalSlice[K][string] }
type TakeOnceRecords = { [K in TakeOnceRecordName]: Record<string, TakeOnceValues[K]> }

export function createTerminalStartupQueueActions(
  set: AppStoreSet,
  get: AppStoreGet
): Pick<
  TerminalSlice,
  | 'queueTabStartupCommand'
  | 'queueTabInitialCwd'
  | 'consumeTabInitialCwd'
  | 'consumeTabStartupCommand'
  | 'queueTabIssueCommandSplit'
  | 'consumeTabIssueCommandSplit'
  | 'consumePendingSnapshot'
  | 'consumePendingColdRestore'
> {
  const takePending = <K extends TakeOnceRecordName>(
    recordName: K,
    id: string
  ): TakeOnceValues[K] | null => {
    const records: TakeOnceRecords = get()
    const pending = records[recordName][id]
    if (!pending) {
      return null
    }
    set((s) => {
      const next = { ...s[recordName] }
      delete next[id]
      return { [recordName]: next }
    })
    return pending
  }
  return {
    queueTabStartupCommand: (tabId, startup) => {
      const normalized = normalizeTabStartupCommand(startup)
      set((s) => ({
        pendingStartupByTabId: replaceRecordEntries(s.pendingStartupByTabId, [[tabId, normalized]])
      }))
    },
    queueTabInitialCwd: (tabId, cwd) => {
      set((s) => ({
        pendingInitialCwdByTabId: {
          ...s.pendingInitialCwdByTabId,
          [tabId]: cwd
        }
      }))
    },
    consumeTabInitialCwd: (tabId) => takePending('pendingInitialCwdByTabId', tabId),
    consumeTabStartupCommand: (tabId, expected) => {
      const pending = get().pendingStartupByTabId[tabId]
      // Why identity, not equality: the one-shot settle must only spend the exact captured
      // startup; a newer queued command for the same tab is someone else's to consume.
      if (!pending || (expected && pending !== expected)) {
        return null
      }
      set((s) => {
        if (s.pendingStartupByTabId[tabId] !== pending) {
          return s
        }
        return {
          pendingStartupByTabId: replaceRecordEntries<TabStartupCommand>(s.pendingStartupByTabId, [
            [tabId, null]
          ])
        }
      })
      return pending
    },
    queueTabIssueCommandSplit: (tabId, issueCommand) => {
      set((s) => ({
        pendingIssueCommandSplitByTabId: {
          ...s.pendingIssueCommandSplitByTabId,
          [tabId]: issueCommand
        }
      }))
    },
    consumeTabIssueCommandSplit: (tabId) => takePending('pendingIssueCommandSplitByTabId', tabId),
    consumePendingSnapshot: (ptyId) => takePending('pendingSnapshotByPtyId', ptyId),
    consumePendingColdRestore: (ptyId) => takePending('pendingColdRestoreByPtyId', ptyId)
  }
}
