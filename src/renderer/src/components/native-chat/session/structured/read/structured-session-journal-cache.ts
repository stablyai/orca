import {
  indexedDbConnection,
  committedTransaction,
  settledRequest
} from '@/app-shell/storage/indexeddb-connection'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { structuredAgentSessionOwnerForTab } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import type { AppState } from '@/store/types'
import type { RuntimeClientTarget } from '../../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { toRuntimeExecutionHostId } from '../../../../../../../shared/execution-host/execution-host'
import { chatPaneKey } from '../../../../../../../shared/agent-session/view/structured-agent-session-projection'
import { chatTabsShowingConversation } from '../../status/structured-agent-session-tabs'
import {
  isAgentJournalCursor,
  type AgentJournalCursor
} from '../../../../../../../shared/agent-session/journal/agent-session-journal-identity'
import type { AgentSessionHistoryPage } from '../../../../../../../shared/agent-session/agent-session-wire'
import type { StructuredAgentSessionState } from '../../../../../../../shared/agent-session/view/live-read/structured-agent-session-reducer'
import { trimStructuredAgentSessionHistory } from '../../../../../../../shared/agent-session/view/live-read/structured-agent-session-history-retention'
import { isAdmissibleAgentJournalRenderItem } from '../../../../../../../shared/agent-session/journal/agent-session-journal-schemas'
import { isAdmissibleAgentJournalSubmission } from '../../../../../../../shared/agent-session/journal/agent-session-journal-submission-schema'

let connect: (() => Promise<IDBDatabase>) | undefined
type JournalStore = 'windows' | 'prefetched' | 'usage'
type JournalWriteBase = { checksum: string | null; epoch?: string | null }
function database() {
  connect ??= indexedDbConnection(indexedDB, 'orca-journal-windows-v1', 1, (db) => {
    for (const name of ['windows', 'usage']) {
      db.createObjectStore(name).createIndex('retention', ['group', 'savedAt'])
    }
  })
  return connect()
}

export function journalCacheKey(
  state: AppState,
  target: RuntimeClientTarget,
  sessionId: string,
  workspaceId?: string
): string | null {
  if (
    typeof indexedDB === 'undefined' ||
    !globalThis.crypto?.subtle ||
    !state.activeOrcaProfileId ||
    isWebClientLocation()
  ) {
    return null
  }
  const environment =
    target.kind === 'environment'
      ? state.runtimeEnvironments.find((host) => host.id === target.environmentId)
      : null
  if (target.kind === 'environment' && !environment) {
    return null
  }
  const hostId = environment ? toRuntimeExecutionHostId(environment.id) : 'local'
  if (!workspaceId) {
    for (const tab of chatTabsShowingConversation(
      state.unifiedTabsByWorktree,
      chatPaneKey(sessionId)
    )) {
      if (structuredAgentSessionOwnerForTab(state, tab) === hostId) {
        workspaceId = tab.worktreeId
        break
      }
    }
  }
  return workspaceId
    ? JSON.stringify([
        state.activeOrcaProfileId,
        hostId,
        environment?.pairingRevision ?? environment?.createdAt,
        workspaceId,
        sessionId
      ])
    : null
}

async function digest(content: string): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(content))
  return Array.from(new Uint8Array(hash), (n) => n.toString(16).padStart(2, '0')).join('')
}

/** The committed checksum, false when another writer won, or null if the window cannot be stored. */
export async function saveJournalWindow(
  key: string,
  state: StructuredAgentSessionState,
  store: 'windows' | 'prefetched' = 'windows',
  base?: JournalWriteBase
): Promise<string | false | null> {
  const { cursor, items, submissions, hasOlder } = trimStructuredAgentSessionHistory(state)
  if (!cursor) {
    return null
  }
  return saveJournalData(store, key, { cursor, items, submissions, hasOlder }, cursor, base)
}

function checksumOf(record: unknown): string | null {
  return record &&
    typeof record === 'object' &&
    'checksum' in record &&
    typeof record.checksum === 'string'
    ? record.checksum
    : null
}

export async function saveJournalData(
  storeName: JournalStore,
  key: string,
  value: unknown,
  cursor?: AgentJournalCursor,
  base?: JournalWriteBase
): Promise<string | false | null> {
  const savedAt = performance.timeOrigin + performance.now()
  const body = JSON.stringify({ key, value })
  if (body.length > 4 * 1024 * 1024) {
    return null
  }
  const checksum = await digest(body)
  const store = storeName === 'prefetched' ? 'windows' : storeName
  const tx = (await database()).transaction(store, 'readwrite')
  const done = committedTransaction(tx)
  const windows = tx.objectStore(store)
  let written = false
  const prior = windows.get(key)
  prior.onsuccess = () => {
    const previous: unknown = prior.result
    if (base && checksumOf(previous) !== base.checksum) {
      // Live snapshots can advance their known epoch; a fetched delta must keep its exact base.
      const liveContinuation =
        storeName === 'windows' &&
        base.epoch !== undefined &&
        (!previous ||
          (isAgentJournalCursor(previous) &&
            (previous.epoch === cursor?.epoch || previous.epoch === base.epoch)))
      if (!liveContinuation) {
        return
      }
    }
    const sequenceOrder =
      cursor && isAgentJournalCursor(previous) && cursor.epoch === previous.epoch
        ? cursor.sequence - previous.sequence
        : 0
    if (
      sequenceOrder < 0 ||
      (sequenceOrder === 0 &&
        previous &&
        typeof previous === 'object' &&
        'savedAt' in previous &&
        typeof previous.savedAt === 'number' &&
        previous.savedAt > savedAt)
    ) {
      return
    }
    windows.put({ body, checksum, savedAt, group: storeName, ...cursor }, key)
    written = true
    const keys = windows
      .index('retention')
      .getAllKeys(IDBKeyRange.bound([storeName, 0], [storeName, Number.MAX_SAFE_INTEGER]))
    keys.onsuccess = () => {
      for (const stale of keys.result.slice(0, Math.max(0, keys.result.length - 32))) {
        windows.delete(stale)
      }
    }
  }
  await done
  return written ? checksum : false
}

async function readRecord(storeName: JournalStore, key: string): Promise<unknown> {
  return settledRequest((await database()).transaction(storeName).objectStore(storeName).get(key))
}

async function verifiedValue(saved: unknown, key: string): Promise<unknown> {
  if (
    !saved ||
    typeof saved !== 'object' ||
    !('body' in saved) ||
    typeof saved.body !== 'string' ||
    (await digest(saved.body)) !== checksumOf(saved)
  ) {
    return null
  }
  const envelope: unknown = JSON.parse(saved.body)
  return envelope &&
    typeof envelope === 'object' &&
    'key' in envelope &&
    envelope.key === key &&
    'value' in envelope
    ? envelope.value
    : null
}

export async function readJournalData(storeName: JournalStore, key: string): Promise<unknown> {
  return verifiedValue(await readRecord(storeName, key), key)
}

export async function readJournalWindowSnapshot(key: string, sessionId: string) {
  const record = await readRecord('windows', key)
  return {
    checksum: checksumOf(record),
    page: journalPage(await verifiedValue(record, key), sessionId)
  }
}

export async function readJournalWindow(
  key: string,
  sessionId: string
): Promise<AgentSessionHistoryPage | null> {
  return (await readJournalWindowSnapshot(key, sessionId)).page
}

function journalPage(data: unknown, sessionId: string): AgentSessionHistoryPage | null {
  if (
    !data ||
    typeof data !== 'object' ||
    !('cursor' in data) ||
    !isAgentJournalCursor(data.cursor) ||
    !('items' in data) ||
    !Array.isArray(data.items) ||
    !data.items.every(isAdmissibleAgentJournalRenderItem) ||
    !('submissions' in data) ||
    !Array.isArray(data.submissions) ||
    !data.submissions.every(isAdmissibleAgentJournalSubmission) ||
    !('hasOlder' in data) ||
    typeof data.hasOlder !== 'boolean'
  ) {
    return null
  }
  const cursor = { epoch: data.cursor.epoch, sequence: data.cursor.sequence }
  return {
    sessionId,
    epoch: cursor.epoch,
    direction: 'tail',
    liveCursor: cursor,
    window: { oldest: null, newest: null, nextCursor: cursor },
    items: data.items,
    submissions: data.submissions,
    removedItemIds: [],
    hasOlder: data.hasOlder,
    hasNewer: false,
    actionablePromptIds: []
  }
}
