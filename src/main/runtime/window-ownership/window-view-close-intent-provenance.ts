import { MAIN_WINDOW_KEY } from '../../../shared/window-ownership/window-claims'
import {
  pairedTerminalTabCloseIntentKey,
  type PairedTerminalTabCloseIntent
} from '../../../shared/workspace-layout/terminal-surfaces/paired-terminal-tab-close-intent'
import type { WorkspaceSessionEntriesPatch } from '../../../shared/workspace-session/workspace-session-entries-patch'
import type {
  WorkspaceSessionPatch,
  WorkspaceSessionState
} from '../../../shared/workspace-session/workspace-session-state-types'

export type CloseIntentField =
  | 'clientHostedBrowserCloseIntentsByEnvironment'
  | 'pairedTerminalTabCloseIntentsByEnvironment'

export type CloseIntentLike = {
  readonly worktreeId: string
  readonly browserPageId?: unknown
  readonly hostTabIds?: unknown
  readonly pairingRevision?: unknown
  readonly closedAt?: unknown
}

type ProvenanceRecord = {
  readonly recorderWindowKey: string
  readonly observedByWindows: Set<string>
}

export function isCloseIntentField(field: string): field is CloseIntentField {
  return (
    field === 'clientHostedBrowserCloseIntentsByEnvironment' ||
    field === 'pairedTerminalTabCloseIntentsByEnvironment'
  )
}

export function closeIntentIdentityKey(field: CloseIntentField, intent: CloseIntentLike): string {
  if (field === 'clientHostedBrowserCloseIntentsByEnvironment') {
    if (typeof intent.browserPageId === 'string') {
      return intent.browserPageId
    }
  }
  if (
    Array.isArray(intent.hostTabIds) &&
    intent.hostTabIds.length > 0 &&
    typeof intent.hostTabIds[0] === 'string'
  ) {
    const paired: PairedTerminalTabCloseIntent = {
      worktreeId: intent.worktreeId,
      hostTabIds: [intent.hostTabIds[0]],
      closedAt: typeof intent.closedAt === 'number' ? intent.closedAt : 0,
      ...(typeof intent.pairingRevision === 'number'
        ? { pairingRevision: intent.pairingRevision }
        : {})
    }
    return pairedTerminalTabCloseIntentKey(paired)
  }
  return JSON.stringify(intent)
}

function provenanceKey(field: CloseIntentField, envId: string, intentKey: string): string {
  return `${field}\0${envId}\0${intentKey}`
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isCloseIntentLikeArray(value: unknown): value is readonly CloseIntentLike[] {
  return (
    Array.isArray(value) &&
    value.every((item) => isPlainRecord(item) && typeof item.worktreeId === 'string')
  )
}

/**
 * Tracks which window recorded or hydrated each in-session close intent so a window that just
 * received a workspace cannot drop a pending close intent it never observed (H3).
 */
export class CloseIntentProvenanceTracker {
  private readonly records = new Map<string, ProvenanceRecord>()

  noteRecorded(field: CloseIntentField, envId: string, intentKey: string, windowKey: string): void {
    const key = provenanceKey(field, envId, intentKey)
    const existing = this.records.get(key)
    if (existing) {
      existing.observedByWindows.add(windowKey)
      return
    }
    this.records.set(key, {
      recorderWindowKey: windowKey,
      observedByWindows: new Set([windowKey])
    })
  }

  noteObserved(field: CloseIntentField, envId: string, intentKey: string, windowKey: string): void {
    const existing = this.records.get(provenanceKey(field, envId, intentKey))
    if (existing) {
      existing.observedByWindows.add(windowKey)
    }
  }

  /** Record that `windowKey` hydrated the close intents currently stored in `session`. */
  noteHydrated(windowKey: string, session: WorkspaceSessionState): void {
    if (this.records.size === 0) {
      return
    }
    this.noteHydratedField(
      windowKey,
      'clientHostedBrowserCloseIntentsByEnvironment',
      session.clientHostedBrowserCloseIntentsByEnvironment
    )
    this.noteHydratedField(
      windowKey,
      'pairedTerminalTabCloseIntentsByEnvironment',
      session.pairedTerminalTabCloseIntentsByEnvironment
    )
  }

  private noteHydratedField(
    windowKey: string,
    field: CloseIntentField,
    byEnv: Readonly<Record<string, readonly CloseIntentLike[]>> | undefined
  ): void {
    if (!byEnv) {
      return
    }
    for (const [envId, list] of Object.entries(byEnv)) {
      for (const intent of list) {
        this.noteObserved(field, envId, closeIntentIdentityKey(field, intent), windowKey)
      }
    }
  }

  isRecordedBy(
    field: CloseIntentField,
    envId: string,
    intentKey: string,
    windowKey: string
  ): boolean {
    return this.records.get(provenanceKey(field, envId, intentKey))?.recorderWindowKey === windowKey
  }

  canWindowClear(
    field: CloseIntentField,
    envId: string,
    intentKey: string,
    windowKey: string,
    ownsWorkspace: boolean
  ): boolean {
    const record = this.records.get(provenanceKey(field, envId, intentKey))
    if (!record) {
      return ownsWorkspace
    }
    if (record.recorderWindowKey === windowKey) {
      return true
    }
    return ownsWorkspace && record.observedByWindows.has(windowKey)
  }

  forget(field: CloseIntentField, envId: string, intentKey: string): void {
    this.records.delete(provenanceKey(field, envId, intentKey))
  }

  /** Keep provenance up to date even on main's single-window bypass so a boot-time move keeps intents (H3). */
  syncSingleWindowMainSave(
    stored: WorkspaceSessionState,
    incoming: Pick<WorkspaceSessionPatch, CloseIntentField>,
    isPatch: boolean
  ): void {
    if (
      (!isPatch || Object.hasOwn(incoming, 'clientHostedBrowserCloseIntentsByEnvironment')) &&
      incoming.clientHostedBrowserCloseIntentsByEnvironment !==
        stored.clientHostedBrowserCloseIntentsByEnvironment
    ) {
      this.syncSingleWindowField(
        'clientHostedBrowserCloseIntentsByEnvironment',
        stored.clientHostedBrowserCloseIntentsByEnvironment,
        incoming.clientHostedBrowserCloseIntentsByEnvironment
      )
    }
    if (
      (!isPatch || Object.hasOwn(incoming, 'pairedTerminalTabCloseIntentsByEnvironment')) &&
      incoming.pairedTerminalTabCloseIntentsByEnvironment !==
        stored.pairedTerminalTabCloseIntentsByEnvironment
    ) {
      this.syncSingleWindowField(
        'pairedTerminalTabCloseIntentsByEnvironment',
        stored.pairedTerminalTabCloseIntentsByEnvironment,
        incoming.pairedTerminalTabCloseIntentsByEnvironment
      )
    }
  }

  syncSingleWindowMainEntriesPatch(
    stored: WorkspaceSessionState,
    entries: WorkspaceSessionEntriesPatch['entries']
  ): void {
    for (const field of [
      'clientHostedBrowserCloseIntentsByEnvironment',
      'pairedTerminalTabCloseIntentsByEnvironment'
    ] as const) {
      const diff = entries[field]
      if (!diff) {
        continue
      }
      const storedField: Readonly<Record<string, readonly CloseIntentLike[]>> | undefined =
        stored[field]
      const rawSet: unknown = diff.set
      if (isPlainRecord(rawSet)) {
        for (const [envId, list] of Object.entries(rawSet)) {
          if (isCloseIntentLikeArray(list)) {
            this.syncSingleWindowEnvList(field, envId, storedField?.[envId], list)
          }
        }
      }
      for (const envId of diff.remove ?? []) {
        this.syncSingleWindowEnvList(field, envId, storedField?.[envId], [])
      }
    }
  }

  private syncSingleWindowField(
    field: CloseIntentField,
    storedByEnv: Readonly<Record<string, readonly CloseIntentLike[]>> | undefined,
    incomingByEnv: Readonly<Record<string, readonly CloseIntentLike[]>> | undefined
  ): void {
    const envIds = new Set([...Object.keys(storedByEnv ?? {}), ...Object.keys(incomingByEnv ?? {})])
    for (const envId of envIds) {
      this.syncSingleWindowEnvList(field, envId, storedByEnv?.[envId], incomingByEnv?.[envId])
    }
  }

  private syncSingleWindowEnvList(
    field: CloseIntentField,
    envId: string,
    storedList: readonly CloseIntentLike[] | undefined,
    incomingList: readonly CloseIntentLike[] | undefined
  ): void {
    const storedKeys = new Set(
      (storedList ?? []).map((intent) => closeIntentIdentityKey(field, intent))
    )
    const incomingKeys = new Set(
      (incomingList ?? []).map((intent) => closeIntentIdentityKey(field, intent))
    )
    for (const key of incomingKeys) {
      if (!storedKeys.has(key)) {
        this.noteRecorded(field, envId, key, MAIN_WINDOW_KEY)
      }
    }
    for (const key of storedKeys) {
      if (!incomingKeys.has(key)) {
        this.forget(field, envId, key)
      }
    }
  }
}
