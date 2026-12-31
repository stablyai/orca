import { draftConversationsFor, reopenedTabs } from '../drafts/mobile-native-chat-draft-tabs'
import { sendIdentity } from '../delivery/mobile-native-chat-send-key'
import {
  CHAT_ANNOTATIONS_STORAGE_PREFIX,
  workspaceScopedKey
} from '../../../../mobile-web-shell/page-storage/page-storage-keys'
import { readPageDeviceStore } from '../../../../mobile-web-shell/bridge/page-storage/page-device-store'
import { recoverableChatRow } from '../drafts/mobile-native-chat-recovery-row'
import { mobileNativeChatAnnotationsDeviceKey } from '../../../../drafts/chat-annotation-key'
import { restoreMobileAnnotations } from './mobile-native-chat-annotations'
import {
  clearedLegacy,
  legacyBackend,
  optimisticStorage,
  readLegacySlotRaw,
  tryClearLegacySlot,
  type LegacySlotRead
} from './mobile-native-chat-legacy-annotations'
import {
  deviceStoreDraftBackend,
  durableDraftRow,
  draftTextHash,
  type DurableDraftRow,
  type DurableDraftRowBackend
} from '../../../../drafts/durable-draft-rows'
import {
  fitSavedAnnotations,
  legacyAnnotationsState,
  type LegacyAnnotationsState,
  isSavedAnnotationsValue,
  parseSavedAnnotations,
  savedAnnotationsValue,
  type MobileNativeChatSavedTabAnnotations
} from './mobile-native-chat-saved-annotations'

export type MobileNativeChatAnnotationsSource = {
  saved: () => Map<string, MobileNativeChatSavedTabAnnotations>
  restore: (scope: string, saved: MobileNativeChatSavedTabAnnotations, merge: boolean) => void
}

type Workspace = {
  hostId: string
  worktreeId: string
  row: DurableDraftRow
  retainedTabs: ReadonlySet<string> | null
  legacyUnread?: boolean
  transferring?: boolean
  closedTabs: Set<string>
}

const workspaces = new Map<string, Workspace>()
let source: MobileNativeChatAnnotationsSource | null = null

export function setMobileNativeChatAnnotationsSource(
  next: MobileNativeChatAnnotationsSource
): void {
  source = next
}

export function mobileNativeChatAnnotationsLegacyKey(hostId: string, worktreeId: string): string {
  return workspaceScopedKey(CHAT_ANNOTATIONS_STORAGE_PREFIX, hostId, worktreeId)
}

export { mobileNativeChatAnnotationsDeviceKey }

function deviceStoreBackend(workspace: Workspace, legacyKey: string): DurableDraftRowBackend {
  const store = readPageDeviceStore()
  const fit = (value: unknown, fits: (value: unknown) => boolean) =>
    fitSavedAnnotations(value, (value) => value, fits)
  if (!store?.available() || !store.scopedAnnotations) {
    return recoverableChatRow(workspace, 'annotations', legacyBackend(legacyKey), null, fit)
  }
  const row = recoverableChatRow(
    workspace,
    'annotations',
    deviceStoreDraftBackend(store, workspace.row.key),
    store,
    fit
  )
  let state: LegacyAnnotationsState | undefined

  async function reconcile(value: unknown, legacy: LegacySlotRead, loading: boolean) {
    const tabs = parseSavedAnnotations(value)
    if (legacy.status === 'read-error' || legacy.status === 'unsupported-version') {
      // Only tabs already known to the device may suppress a later import, even after a clear.
      if (!state || 'legacyUnread' in state) {
        state = {
          legacyUnread: [
            ...new Set([...(state?.legacyUnread ?? tabs.keys()), ...workspace.closedTabs])
          ]
        }
      }
      workspace.legacyUnread = 'legacyUnread' in state
      const pending = savedAnnotationsValue(tabs, state)
      if (!loading) {
        await row.write(pending)
      }
      return { value: pending, clean: false }
    }

    if (legacy.status === 'empty') {
      if (!optimisticStorage) {
        state = undefined
      }
      workspace.legacyUnread = !!state && 'legacyUnread' in state
      if (loading && (state || !legacyAnnotationsState(value))) {
        return { value, clean: !state }
      }
      const target = savedAnnotationsValue(tabs, state)
      const written = await row.write(target)
      return { value: target, clean: written && !state }
    }

    workspace.legacyUnread = false
    // A legacy-only session can write a fresh batch while a previous removal is still pending.
    const hash = draftTextHash(legacy.raw)
    const migrated =
      state && 'legacyClearPending' in state && (!state.legacyHash || state.legacyHash === hash)
    if (!migrated) {
      const excluded = new Set(
        !state ? tabs.keys() : 'legacyUnread' in state ? state.legacyUnread : []
      )
      const missing = new Map([...legacy.tabs].filter(([id]) => !excluded.has(id)))
      if (loading) {
        for (const [id, saved] of missing) {
          const current = tabs.get(id)
          if (!current) {
            tabs.set(id, saved)
            continue
          }
          const sends = new Map(
            [...(saved.inFlight ?? []), ...(current.inFlight ?? [])].map((send) => [
              sendIdentity(send),
              send
            ])
          )
          tabs.set(id, {
            sessionId: current.sessionId ?? saved.sessionId,
            annotations: restoreMobileAnnotations(current.annotations, saved.annotations),
            ...(sends.size ? { inFlight: [...sends.values()] } : {})
          })
        }
      } else {
        // Rehydrate live drafts too, so later saves in another tab cannot undo the import.
        restore(workspace, savedAnnotationsValue(missing), true)
      }
    }
    if (legacy.raw !== clearedLegacy || !state || 'legacyUnread' in state) {
      state = { legacyClearPending: true, legacyHash: hash }
    }
    const current = loading ? tabs : parseSavedAnnotations(snapshot(workspace))
    const pending = savedAnnotationsValue(current, state)
    // A fitted (truncated) migration is not a replacement for the original.
    if (
      !(await row.write(pending)) ||
      !(await tryClearLegacySlot(legacyKey, legacy.raw, workspace))
    ) {
      return { value: pending, clean: false }
    }
    const clean = savedAnnotationsValue(current)
    if (!(await row.write(clean))) {
      return { value: pending, clean: false }
    }
    state = undefined
    return { value: clean, clean: true }
  }

  return {
    read: async () => {
      const [stored, legacy] = await Promise.all([
        row.read(),
        readLegacySlotRaw(legacyKey, workspace)
      ])
      if (!stored.ok || (stored.value !== null && !isSavedAnnotationsValue(stored.value))) {
        return { ok: false }
      }
      state = legacyAnnotationsState(stored.value)
      const result = await reconcile(stored.value, legacy, true)
      return { ok: true, value: result.value }
    },
    write: async (value) => {
      if (!state) {
        return row.write(value)
      }
      const legacy = await readLegacySlotRaw(legacyKey, workspace)
      const result = await reconcile(snapshot(workspace), legacy, false)
      // DurableDraftRow remembers the pre-read snapshot only if it still matches what we wrote.
      return result.clean && JSON.stringify(result.value) === JSON.stringify(value)
    }
  }
}

function workspaceFor(hostId: string, worktreeId: string): Workspace {
  const legacyKey = mobileNativeChatAnnotationsLegacyKey(hostId, worktreeId)
  let workspace = workspaces.get(legacyKey)
  if (!workspace) {
    const created: Workspace = {
      hostId,
      worktreeId,
      retainedTabs: null,
      closedTabs: new Set(),
      row: durableDraftRow(mobileNativeChatAnnotationsDeviceKey(hostId, worktreeId), {
        backend: () => {
          const backend = deviceStoreBackend(created, legacyKey)
          return {
            read: backend.read,
            write: async (value) => !created.transferring && backend.write(value)
          }
        },
        snapshot: () => snapshot(created),
        restore: (value) => restore(created, value)
      })
    }
    workspace = created
    workspaces.set(legacyKey, workspace)
  }
  return workspace
}

// Only tab scopes (`host\0worktree\0tab`) are saved; queued-message edits stay in memory.
function tabOf(scope: string): { workspace: Workspace; tabId: string } | null {
  const [hostId, worktreeId, tabId, ...rest] = scope.split('\0')
  return hostId && worktreeId && tabId && rest.length === 0
    ? { workspace: workspaceFor(hostId, worktreeId), tabId }
    : null
}

function restore(workspace: Workspace, value: unknown, merge = false): void {
  const tabs = parseSavedAnnotations(value)
  const reopened = reopenedTabs(draftConversationsFor(workspace.hostId, workspace.worktreeId), tabs)
  for (const [tabId, saved] of tabs) {
    const target = reopened.get(tabId) ?? tabId
    const live = workspace.retainedTabs?.has(target) ?? true
    if (live && !workspace.closedTabs.has(tabId) && !workspace.closedTabs.has(target)) {
      source?.restore(`${workspace.hostId}\0${workspace.worktreeId}\0${target}`, saved, merge)
    }
  }
  if (!workspace.legacyUnread) {
    workspace.retainedTabs = null
    workspace.closedTabs.clear()
  }
}

function snapshot(workspace: Workspace): unknown {
  const tabs = new Map<string, MobileNativeChatSavedTabAnnotations>()
  const { sessions } = draftConversationsFor(workspace.hostId, workspace.worktreeId)
  for (const [scope, saved] of source?.saved() ?? []) {
    const tab = tabOf(scope)
    if (tab?.workspace === workspace) {
      const sessionId = sessions.get(tab.tabId)
      tabs.set(tab.tabId, sessionId ? { ...saved, sessionId } : saved)
    }
  }
  return savedAnnotationsValue(tabs)
}

// Keep the saved tray until its replacement in the queue or unconfirmed sends has landed.
export function markAnnotationTransfer(hostId: string, worktreeId: string, pending: boolean): void {
  const workspace = workspaces.get(mobileNativeChatAnnotationsLegacyKey(hostId, worktreeId))
  if (workspace && (pending || workspace.transferring)) {
    workspace.transferring = pending
    if (!pending) {
      workspace.row.save('immediate')
    }
  }
}

export async function loadMobileNativeChatAnnotations(
  hostId: string,
  worktreeId: string
): Promise<boolean> {
  const { row } = workspaceFor(hostId, worktreeId)
  await row.load()
  return row.state() === 'loaded'
}

export function saveMobileNativeChatAnnotations(
  scope: string,
  timing: 'immediate' | 'deferred'
): void {
  if (source) {
    tabOf(scope)?.workspace.row.save(timing)
  }
}

export async function flushMobileNativeChatAnnotationsSave(scope: string): Promise<void> {
  const tab = source ? tabOf(scope) : null
  if (!tab) {
    return
  }
  tab.workspace.row.save('immediate')
  await tab.workspace.row.load()
}

export function retainSavedMobileNativeChatAnnotations(
  hostId: string,
  worktreeId: string,
  tabIds: readonly string[]
): void {
  const workspace = workspaceFor(hostId, worktreeId)
  if (workspace.row.state() === 'pending' || workspace.legacyUnread) {
    workspace.retainedTabs = new Set(tabIds)
  }
  workspace.row.save('immediate')
}

export function closeSavedMobileNativeChatAnnotations(scope: string): void {
  const tab = tabOf(scope)
  if (tab) {
    if (tab.workspace.row.state() === 'pending' || tab.workspace.legacyUnread) {
      tab.workspace.closedTabs.add(tab.tabId)
    }
    tab.workspace.row.save('immediate')
  }
}
