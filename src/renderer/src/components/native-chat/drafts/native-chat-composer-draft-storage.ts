// Use IndexedDB so drafts do not compete with settings for localStorage quota.

import type { JSONContent } from '@tiptap/react'
import {
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { createIndexedDbNativeChatComposerDraftStorage } from './native-chat-composer-draft-indexeddb'
import type { StructuredAgentSessionTargetSelection } from '../../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import { isAgentSessionProviderSwitchReleased } from '../../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch-release'
import { isStructuredAgentId } from '../../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { nativeChatDraftWithoutLegacyImages } from '../native-chat-composer-legacy-images'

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
}

export type NativeChatComposerDraft = {
  readonly text: string
  readonly pastedTextFiles?: Readonly<Record<string, string>>
  /** The editor's document for exactly `text`; dropped when the text changes without one. */
  readonly document?: JSONContent
  readonly images: readonly NativeChatComposerDraftImage[]
  readonly targetSelection?: NativeChatComposerTargetSelection
}

/** The workspace whose chat the draft was written in; its removal deletes the draft. */
export type NativeChatComposerDraftOwner = {
  readonly workspaceId: string
  readonly executionHostId: ExecutionHostId
}

export type StoredNativeChatComposerDraft = NativeChatComposerDraft & {
  /** Unmarked documentless drafts may still contain automatic legacy image tokens. */
  readonly textFormat?: 'literal'
  readonly savedAt: number
  readonly owner?: NativeChatComposerDraftOwner
}

/** Resolve writes/removals only after commit; reject refused persistence. */
export type NativeChatComposerDraftStorage = {
  loadAll(): Promise<ReadonlyMap<string, unknown>>
  read(scopeKey: string): Promise<unknown>
  write(scopeKey: string, draft: StoredNativeChatComposerDraft): Promise<void>
  remove(scopeKeys: readonly string[]): Promise<void>
  /** Reads the stored record and writes what `apply` makes of it, as one change. */
  update(
    scopeKey: string,
    apply: (stored: unknown) => StoredNativeChatComposerDraft | null
  ): Promise<void>
}

/** Use run-local storage without IndexedDB and as the controllable test backend. */
export function createMemoryNativeChatComposerDraftStorage(): NativeChatComposerDraftStorage & {
  readonly drafts: Map<string, StoredNativeChatComposerDraft>
  refuseWrites: boolean
} {
  const drafts = new Map<string, StoredNativeChatComposerDraft>()
  const storage = {
    drafts,
    refuseWrites: false,
    loadAll: async () => new Map(drafts),
    read: async (scopeKey: string) => drafts.get(scopeKey),
    write: (scopeKey: string, draft: StoredNativeChatComposerDraft) => {
      if (storage.refuseWrites) {
        return Promise.reject(new DOMException('refused', 'QuotaExceededError'))
      }
      drafts.set(scopeKey, draft)
      return Promise.resolve()
    },
    remove: (scopeKeys: readonly string[]) => {
      for (const scopeKey of scopeKeys) {
        drafts.delete(scopeKey)
      }
      return Promise.resolve()
    },
    update: (
      scopeKey: string,
      apply: (stored: unknown) => StoredNativeChatComposerDraft | null
    ) => {
      if (storage.refuseWrites) {
        return Promise.reject(new DOMException('refused', 'QuotaExceededError'))
      }
      const next = apply(drafts.get(scopeKey))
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isEditorNode(value: unknown, depth: number): value is JSONContent {
  // Bound recursion before legacy cleanup or the editor traverses damaged/cyclic stored content.
  if (depth > 100 || !isRecord(value) || typeof value.type !== 'string') {
    return false
  }
  const { text, attrs, marks, content } = value
  if (text !== undefined && typeof text !== 'string') {
    return false
  }
  if (attrs !== undefined) {
    if (!isRecord(attrs)) {
      return false
    }
    for (const key of ['token', 'path']) {
      if (attrs[key] != null && typeof attrs[key] !== 'string') {
        return false
      }
    }
  }
  if (
    marks !== undefined &&
    (!Array.isArray(marks) ||
      !marks.every(
        (mark) =>
          isRecord(mark) &&
          typeof mark.type === 'string' &&
          (mark.attrs === undefined || isRecord(mark.attrs))
      ))
  ) {
    return false
  }
  return (
    content === undefined ||
    (Array.isArray(content) && content.every((child) => isEditorNode(child, depth + 1)))
  )
}

/** Unsafe documents fall back to the saved text without losing the rest of the draft. */
function isEditorDocument(value: unknown): value is JSONContent {
  return isEditorNode(value, 0) && value.type === 'doc'
}

function parseImage(value: unknown): NativeChatComposerDraftImage | null {
  if (!isRecord(value)) {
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
  if (!isRecord(value)) {
    return undefined
  }
  const entries = Object.entries(value).filter(
    (entry): entry is [string, string] => typeof entry[1] === 'string'
  )
  return entries.length ? Object.fromEntries(entries) : undefined
}

function parseTargetSelection(value: unknown): NativeChatComposerTargetSelection | undefined {
  if (!isRecord(value) || !isStructuredAgentId(value.agent)) {
    return undefined
  }
  const options = parseStringRecord(value.options)
  return {
    agent: value.agent,
    ...(options ? { options } : {}),
    ...(typeof value.permissionMode === 'string' ? { permissionMode: value.permissionMode } : {}),
    ...(typeof value.modelLabel === 'string' ? { modelLabel: value.modelLabel } : {}),
    ...(typeof value.pickedFromAgent === 'string' ? { pickedFromAgent: value.pickedFromAgent } : {})
  }
}

function parseOwner(value: unknown): NativeChatComposerDraftOwner | undefined {
  if (!isRecord(value)) {
    return undefined
  }
  const { workspaceId, executionHostId } = value
  const host = typeof executionHostId === 'string' ? parseExecutionHostId(executionHostId) : null
  return typeof workspaceId === 'string' && host
    ? { workspaceId, executionHostId: host.id }
    : undefined
}

/** A stored value as a draft, or null when it isn't one (a newer or damaged record). */
export function parseStoredNativeChatComposerDraft(
  value: unknown
): StoredNativeChatComposerDraft | null {
  if (!isRecord(value)) {
    return null
  }
  const { text, document, images, savedAt } = value
  if (typeof text !== 'string' || typeof savedAt !== 'number' || !Array.isArray(images)) {
    return null
  }
  const pastedTextFiles = isRecord(value.pastedTextFiles)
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
  const owner = parseOwner(value.owner)
  // Unreleased, a pick saved by a build with switching on is dropped, as builds before picks did.
  const targetSelection = isAgentSessionProviderSwitchReleased()
    ? parseTargetSelection(value.targetSelection)
    : undefined
  const editorDocument = isEditorDocument(document) ? document : undefined
  return {
    ...nativeChatDraftWithoutLegacyImages(
      text,
      editorDocument,
      value.textFormat === 'literal' ? 'literal' : undefined
    ),
    textFormat: 'literal',
    ...(pastedTextFiles ? { pastedTextFiles } : {}),
    images: images.flatMap((image) => parseImage(image) ?? []),
    savedAt,
    ...(owner ? { owner } : {}),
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
  text?: string
  pastedTextFiles?: Readonly<Record<string, string>>
  /** Present, even as undefined, to replace the document. */
  document?: JSONContent
  images?: readonly NativeChatComposerDraftImage[]
  /** Present, even as undefined, to replace the picked agent. */
  targetSelection?: NativeChatComposerTargetSelection
  /** Text shown but never saved while the draft still holds exactly it. */
  unsavedText?: string
  /** A new draft's owner when its chat may no longer be open to name it: the one it was begun in. */
  owner?: NativeChatComposerDraftOwner
}
