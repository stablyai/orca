// Use IndexedDB so drafts do not compete with settings for localStorage quota.

import type { JSONContent } from '@tiptap/react'
import type { PendingPaneEdit } from './native-chat-pane-draft-edits'
import {
  parseDraftOwner,
  parseLaunchMoveTarget,
  type LaunchMoveTarget
} from './native-chat-draft-scope'
import {
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { createIndexedDbNativeChatComposerDraftStorage } from './native-chat-composer-draft-indexeddb'
import type { StructuredAgentSessionTargetSelection } from '../../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import { isAgentSessionProviderSwitchReleased } from '../../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch-release'
import { isStructuredAgentId } from '../../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { isNativeChatDocumentPickedSkill } from './native-chat-prompt-skill-offset'
import { isPlainRecord } from '../../../../../shared/validation/plain-record'

export type NativeChatComposerDraftImage = {
  id: string
  /** Empty for an image Orca could not keep. */
  path: string
  connectionId?: string
  /** Set on an image Orca could not keep: the file name the user must attach again. */
  unavailableName?: string
}

/** Another agent picked in the chat, which the next accepted send switches to. */
export type NativeChatComposerTargetSelection = StructuredAgentSessionTargetSelection & {
  readonly modelLabel?: string
  /** The chat's running agent when this pick was made; stale picks stop applying once the chat moves. */
  readonly pickedFromAgent?: string
  readonly pickedOnHost?: ExecutionHostId
  readonly pickedAtFence?: number
  readonly pickedAtProviderFence?: number
}

export type NativeChatComposerDraft = {
  readonly text: string
  readonly pastedTextFiles?: Readonly<Record<string, string>>
  /** The editor's document for exactly `text`; dropped when the text changes without one. */
  readonly document?: JSONContent
  /** Command-position skill token picked from the slash menu; kept across restarts while valid. */
  readonly skillOrigin?: string
  readonly images: readonly NativeChatComposerDraftImage[]
  readonly targetSelection?: NativeChatComposerTargetSelection
}

/** The workspace whose chat the draft was written in; its removal deletes the draft. */
export type NativeChatComposerDraftOwner = {
  readonly workspaceId: string
  readonly executionHostId: ExecutionHostId
  /** Lets a window that missed a live move find the same terminal when it next connects. */
  readonly panePtyId?: string
}

export type StoredNativeChatComposerDraft = NativeChatComposerDraft & {
  readonly stagedAudio?: { scope: string; paths: readonly string[] }
  readonly savedAt: number
  readonly owner?: NativeChatComposerDraftOwner
  readonly launchMoveTarget?: LaunchMoveTarget
  readonly launchReceipt?: string
  readonly paneTransferId?: string
  readonly paneTransferSpan?: readonly number[]
}

export type CopiedPaneDraft = {
  readonly sourceAt: number
  readonly origin: { scope: string; sourceAt: number; pending?: PendingPaneEdit }
  readonly installed: StoredNativeChatComposerDraft
  readonly destination?: StoredNativeChatComposerDraft
  readonly pendingDestination?: PendingPaneEdit
}

export type DeferredDraftRemoval = {
  destinationScope: string
  savedAt: number
  pane?: CopiedPaneDraft
  /** The destination's own write also removes the source. */
  together?: true
}

/** Resolve writes/removals only after commit; reject refused persistence. */
export type NativeChatComposerDraftStorage = {
  loadAll(receipts?: Map<string, number>): Promise<ReadonlyMap<string, unknown>>
  read(scopeKey: string): Promise<unknown>
  write(scopeKey: string, draft: StoredNativeChatComposerDraft, receipt?: string): Promise<void>
  remove(scopeKeys: readonly string[], receipts?: readonly string[]): Promise<void>
  /** Read all involved drafts, write the result and retire its sources in one transaction.
   *  `apply` drops a source from the map to keep it. */
  update(
    scopeKey: string,
    apply: (
      stored: unknown,
      sources: Map<string, unknown>,
      committed: ReadonlySet<string>
    ) => StoredNativeChatComposerDraft | null | undefined,
    retire?: Iterable<string>,
    receipts?: readonly string[]
  ): Promise<void>
}

/** Use run-local storage without IndexedDB and as the controllable test backend. */
export function createMemoryNativeChatComposerDraftStorage(): NativeChatComposerDraftStorage & {
  readonly drafts: Map<string, StoredNativeChatComposerDraft>
  refuseWrites: boolean
} {
  const drafts = new Map<string, StoredNativeChatComposerDraft>()
  const committed = new Map<string, number>()
  const storage = {
    drafts,
    refuseWrites: false,
    loadAll: async (receipts?: Map<string, number>) => {
      if (receipts) {
        for (const [id, at] of committed) {
          receipts.set(id, at)
        }
      }
      return new Map(drafts)
    },
    read: async (scopeKey: string) => drafts.get(scopeKey),
    write: (scopeKey: string, draft: StoredNativeChatComposerDraft, receipt?: string) => {
      if (storage.refuseWrites) {
        return Promise.reject(new DOMException('refused', 'QuotaExceededError'))
      }
      if (receipt) {
        committed.set(receipt, Date.now())
      }
      drafts.set(scopeKey, draft)
      return Promise.resolve()
    },
    remove: (scopeKeys: readonly string[], receipts: readonly string[] = []) => {
      for (const id of receipts) {
        committed.delete(id)
      }
      for (const scopeKey of scopeKeys) {
        drafts.delete(scopeKey)
      }
      return Promise.resolve()
    },
    update: (
      scopeKey: string,
      apply: (
        stored: unknown,
        sources: Map<string, unknown>,
        committed: ReadonlySet<string>
      ) => StoredNativeChatComposerDraft | null | undefined,
      retire?: Iterable<string>,
      receipts: readonly string[] = []
    ) => {
      if (storage.refuseWrites) {
        return Promise.reject(new DOMException('refused', 'QuotaExceededError'))
      }
      const sources = new Map<string, unknown>()
      for (const key of retire ?? []) {
        sources.set(key, drafts.get(key))
      }
      const next = apply(
        drafts.get(scopeKey),
        sources,
        new Set(receipts.filter((id) => committed.has(id) || committed.has(id.split(':', 1)[0]!)))
      )
      if (next === undefined) {
        return Promise.resolve()
      }
      for (const id of receipts) {
        committed.set(id, Date.now())
      }
      for (const key of sources.keys()) {
        drafts.delete(key)
      }
      if (next) {
        drafts.set(scopeKey, next)
      } else {
        drafts.delete(scopeKey)
      }
      return Promise.resolve()
    }
  }
  return storage
}

let storage: NativeChatComposerDraftStorage | null = null

export function nativeChatComposerDraftStorage(): NativeChatComposerDraftStorage {
  storage ??=
    typeof indexedDB === 'undefined'
      ? createMemoryNativeChatComposerDraftStorage()
      : createIndexedDbNativeChatComposerDraftStorage(indexedDB)
  return storage
}

export function setNativeChatComposerDraftStorageForTests(
  next: NativeChatComposerDraftStorage | null
): void {
  storage = next
}

/** Only the editor's own root node is restored; anything else falls back to the plain text. */
function isEditorDocument(value: unknown): value is JSONContent {
  return isPlainRecord(value) && value.type === 'doc'
}

function parseImage(value: unknown): NativeChatComposerDraftImage | null {
  if (!isPlainRecord(value)) {
    return null
  }
  const { id, path, connectionId, unavailableName } = value
  if (typeof id !== 'string') {
    return null
  }
  if (typeof unavailableName === 'string') {
    return { id, path: '', unavailableName }
  }
  if (typeof path !== 'string' || path === '') {
    return null
  }
  return { id, path, ...(typeof connectionId === 'string' ? { connectionId } : {}) }
}

function parseStringRecord(value: unknown): Record<string, string> | undefined {
  if (!isPlainRecord(value)) {
    return undefined
  }
  const entries = Object.entries(value).filter(
    (entry): entry is [string, string] => typeof entry[1] === 'string'
  )
  return entries.length ? Object.fromEntries(entries) : undefined
}

const parseFence = (v: unknown) =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : undefined

function parseTargetSelection(value: unknown): NativeChatComposerTargetSelection | undefined {
  if (!isPlainRecord(value) || !isStructuredAgentId(value.agent)) {
    return undefined
  }
  const options = parseStringRecord(value.options)
  const pickedOnHost =
    typeof value.pickedOnHost === 'string'
      ? parseExecutionHostId(value.pickedOnHost)?.id
      : undefined
  const pickedAtFence = parseFence(value.pickedAtFence)
  const rawProviderFence = parseFence(value.pickedAtProviderFence)
  const pickedAtProviderFence =
    pickedAtFence !== undefined &&
    rawProviderFence !== undefined &&
    rawProviderFence <= pickedAtFence
      ? rawProviderFence
      : undefined
  return {
    agent: value.agent,
    ...(options ? { options } : {}),
    ...(typeof value.permissionMode === 'string' ? { permissionMode: value.permissionMode } : {}),
    ...(typeof value.modelLabel === 'string' ? { modelLabel: value.modelLabel } : {}),
    ...(pickedOnHost ? { pickedOnHost } : {}),
    ...(typeof value.pickedFromAgent === 'string'
      ? { pickedFromAgent: value.pickedFromAgent }
      : {}),
    ...(pickedAtFence !== undefined ? { pickedAtFence } : {}),
    ...(pickedAtProviderFence !== undefined ? { pickedAtProviderFence } : {})
  }
}

/** A stored value as a draft, or null when it isn't one (a newer or damaged record). */
export function parseStoredNativeChatComposerDraft(
  value: unknown
): StoredNativeChatComposerDraft | null {
  if (!isPlainRecord(value)) {
    return null
  }
  const { text, document, images, savedAt, stagedAudio: audio } = value
  if (typeof text !== 'string' || typeof savedAt !== 'number' || !Array.isArray(images)) {
    return null
  }
  const pastedTextFiles = isPlainRecord(value.pastedTextFiles)
    ? Object.fromEntries(
        Object.entries(value.pastedTextFiles).flatMap(([id, path]): [string, string][] =>
          /^[0-9a-f-]{36}$/.test(id) &&
          typeof path === 'string' &&
          path !== '' &&
          text.includes(`[Pasted text](orca-paste:${id})`)
            ? [[id, path]]
            : []
        )
      )
    : undefined
  const { scope, paths } = isPlainRecord(audio) ? audio : {}
  const owner = parseDraftOwner(value.owner)
  const launchMoveTarget = parseLaunchMoveTarget(value.launchMoveTarget)
  const span = value.paneTransferSpan
  const parsedDocument = text !== '' && isEditorDocument(document) ? document : undefined
  const rawSkillOrigin =
    typeof value.skillOrigin === 'string' && value.skillOrigin !== ''
      ? value.skillOrigin
      : undefined
  const skillOrigin =
    rawSkillOrigin && isNativeChatDocumentPickedSkill(rawSkillOrigin, text, parsedDocument)
      ? rawSkillOrigin
      : undefined
  // Unreleased, a pick saved by a build with switching on is dropped, as builds before picks did.
  const targetSelection = isAgentSessionProviderSwitchReleased()
    ? parseTargetSelection(value.targetSelection)
    : undefined
  return {
    text,
    ...(pastedTextFiles ? { pastedTextFiles } : {}),
    ...(typeof scope === 'string' && Array.isArray(paths)
      ? { stagedAudio: { scope, paths: paths.filter((p) => typeof p === 'string') } }
      : {}),
    ...(parsedDocument ? { document: parsedDocument } : {}),
    ...(skillOrigin ? { skillOrigin } : {}),
    images: images.flatMap((image) => parseImage(image) ?? []),
    savedAt,
    ...(Array.isArray(span) && span.length === 3 && span.every(Number.isSafeInteger)
      ? { paneTransferSpan: span }
      : {}),
    ...(typeof value.paneTransferId === 'string' ? { paneTransferId: value.paneTransferId } : {}),
    ...(owner ? { owner } : {}),
    ...(launchMoveTarget ? { launchMoveTarget } : {}),
    ...(typeof value.launchReceipt === 'string' && value.launchReceipt.startsWith('launch-move-')
      ? { launchReceipt: value.launchReceipt }
      : {}),
    ...(targetSelection ? { targetSelection } : {})
  }
}

const LEGACY_LOCAL_STORAGE_PREFIX = 'orca:nativeChatComposerDraft:v1:'

/** Remove unreleased legacy localStorage drafts. */
export function removeLegacyLocalStorageNativeChatComposerDrafts(): void {
  try {
    const keys: string[] = []
    for (let position = 0; position < localStorage.length; position += 1) {
      const key = localStorage.key(position)
      if (key?.startsWith(LEGACY_LOCAL_STORAGE_PREFIX)) {
        keys.push(key)
      }
    }
    for (const key of keys) {
      localStorage.removeItem(key)
    }
  } catch {
    // No localStorage: nothing was kept there either.
  }
}

export type NativeChatComposerDraftChange = {
  launchReceipt?: string
  text?: string
  pastedTextFiles?: Readonly<Record<string, string>>
  /** Present, even as undefined, to replace the document. */
  document?: JSONContent
  /** Present, even as undefined, to replace the picked command-position skill origin. */
  skillOrigin?: string
  images?: readonly NativeChatComposerDraftImage[]
  /** Present, even as undefined, to replace the picked agent. */
  targetSelection?: NativeChatComposerTargetSelection
  /** Text shown but never saved while the draft still holds exactly it. */
  unsavedText?: string
  /** A new draft's owner when its chat may no longer be open to name it: the one it was begun in. */
  owner?: NativeChatComposerDraftOwner
}
