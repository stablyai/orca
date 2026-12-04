import type * as monacoTypes from 'monaco-editor'
import { toast } from 'sonner'
import type { LspDocumentContext, LspServerStatus } from '../../../shared/lsp-types'
import type { Monaco } from './monaco-lsp-conversions'
import { lspStartupNoticeDeduplicator } from './lsp-startup-notice-deduplicator'
import { clearLspNavigationModels } from './monaco-lsp-navigation-models'
import { editorBufferPathKey } from '@/store/slices/editor/buffers/editor-buffer-identity'

export type LspModelContext = LspDocumentContext & {
  modelUri: string
  /** Ready for requests; a failed request clears it to force a status retry. */
  opened: boolean
  /** The main process holds this document id, so teardown must close it even after a failed request. */
  backendOpen: boolean
  /** The last view released this context; no new open may start. */
  released: boolean
  status: LspServerStatus | null
  lastSyncedContent: string
  changeTimer: ReturnType<typeof setTimeout> | null
  changePromise: Promise<void> | null
  openPromise: Promise<void> | null
  nextOpenRetryAt: number
}

type LspModelEntry = {
  context: LspModelContext
  references: number
  disposed: boolean
}

export const LSP_MARKER_OWNER = 'orca-lsp'
const CHANGE_DEBOUNCE_MS = 250
const OPEN_RETRY_DELAY_MS = 2_000
// Why: Monaco already wires its TypeScript worker for JS/TS. Registering a
// second external provider there duplicates completions and definitions.
export const SUPPORTED_LSP_LANGUAGES = ['rust', 'c', 'cpp', 'go', 'python', 'kotlin', 'java']

const entriesByModelUri = new Map<string, LspModelEntry>()
const rendererLspInstanceId = Math.random().toString(36).slice(2)
let nextLspDocumentId = 1

export function hasLspApi(): boolean {
  return typeof window !== 'undefined' && Boolean(window.api?.lsp)
}

function createDocumentId(modelUri: string): string {
  return `${rendererLspInstanceId}:${nextLspDocumentId++}:${modelUri}`
}

export function findLspModelContext(
  model: monacoTypes.editor.ITextModel
): LspModelContext | undefined {
  return entriesByModelUri.get(model.uri.toString())?.context
}

export function findOpenLspNavigationModel(
  monaco: Monaco,
  context: LspModelContext,
  filePath: string
): monacoTypes.editor.ITextModel | undefined {
  const targetPathKey = editorBufferPathKey(filePath, false)
  for (const entry of entriesByModelUri.values()) {
    if (
      editorBufferPathKey(entry.context.filePath, false) === targetPathKey &&
      entry.context.worktreeId === context.worktreeId &&
      entry.context.connectionId === context.connectionId &&
      entry.context.runtimeEnvironmentId === context.runtimeEnvironmentId
    ) {
      return monaco.editor.getModel(monaco.Uri.parse(entry.context.modelUri)) ?? undefined
    }
  }
  return undefined
}

export function listLspModelContexts(): Iterable<LspModelContext> {
  return Array.from(entriesByModelUri.values(), (entry) => entry.context)
}

function documentPayload(context: LspModelContext, content = context.content): LspDocumentContext {
  return { ...documentIdentityPayload(context), content }
}

export function documentIdentityPayload(
  context: LspModelContext
): Omit<LspDocumentContext, 'content'> {
  return {
    worktreeId: context.worktreeId,
    worktreePath: context.worktreePath,
    filePath: context.filePath,
    languageId: context.languageId,
    connectionId: context.connectionId,
    runtimeEnvironmentId: context.runtimeEnvironmentId,
    documentId: context.documentId
  }
}

function sameDocumentIdentity(context: LspModelContext, args: LspDocumentContext): boolean {
  return (
    editorBufferPathKey(context.worktreePath, false) ===
      editorBufferPathKey(args.worktreePath, false) &&
    editorBufferPathKey(context.filePath, false) === editorBufferPathKey(args.filePath, false) &&
    context.languageId === args.languageId &&
    (context.connectionId ?? undefined) === (args.connectionId ?? undefined) &&
    (context.runtimeEnvironmentId ?? undefined) === (args.runtimeEnvironmentId ?? undefined) &&
    (!args.documentId || !context.documentId || context.documentId === args.documentId)
  )
}

/** Call after any server answer: the scope's startup-failure notice is no longer true. */
export function markLspServerStarted(context: LspModelContext): void {
  lspStartupNoticeDeduplicator.clear(context)
  const staleToastId = lspStartupNoticeDeduplicator.takeToastId(context)
  // toast.dismiss() without an id would close every toast.
  if (staleToastId) {
    toast.dismiss(staleToastId)
  }
}

function queueDocumentChange(context: LspModelContext, content: string): Promise<void> {
  const previous = context.changePromise?.catch(() => undefined) ?? Promise.resolve()
  const run = previous.then(async () => {
    if (!context.opened || context.status?.state !== 'available' || !hasLspApi()) {
      return
    }
    await window.api.lsp.changeDocument(documentPayload(context, content))
    markLspServerStarted(context)
    // Track what the server holds, even if the editor has moved on (e.g. an undo back to older text).
    context.lastSyncedContent = content
  })
  const queued = run.catch(() => undefined)
  context.changePromise = queued
  void queued.finally(() => {
    if (context.changePromise === queued) {
      context.changePromise = null
    }
  })
  return run
}

async function openContext(context: LspModelContext): Promise<void> {
  if (!hasLspApi()) {
    return
  }
  try {
    const status = await window.api.lsp.getStatus(documentIdentityPayload(context))
    context.status = status
    if (status.state !== 'available') {
      context.opened = false
      context.nextOpenRetryAt = Date.now() + OPEN_RETRY_DELAY_MS
      return
    }
    const openedContent = context.content
    await window.api.lsp.openDocument(documentPayload(context, openedContent))
    context.backendOpen = true
    markLspServerStarted(context)
    context.opened = true
    context.nextOpenRetryAt = 0
    context.lastSyncedContent = openedContent
    if (context.content !== openedContent) {
      await queueDocumentChange(context, context.content)
    }
  } catch {
    context.opened = false
    context.nextOpenRetryAt = Date.now() + OPEN_RETRY_DELAY_MS
    throw new Error('LSP document open failed')
  }
}

async function ensureContextOpen(context: LspModelContext): Promise<boolean> {
  const previousOpen = context.openPromise
  await previousOpen
  // Another request may have started a reopen while this one waited; join it instead of racing it.
  if (context.openPromise !== previousOpen) {
    return ensureContextOpen(context)
  }
  if (context.status?.state === 'available' && context.opened) {
    return true
  }
  if (context.released || Date.now() < context.nextOpenRetryAt) {
    return false
  }
  // Why: SSH reconnects and late server installs can turn an unavailable LSP
  // into an available one while the editor stays mounted. Retry on demand with
  // a short cooldown instead of making availability sticky for the tab lifetime.
  context.openPromise = openContext(context).catch(() => undefined)
  await context.openPromise
  return context.status?.state === 'available' && context.opened
}

export async function ensureLatestLspDocumentContent(context: LspModelContext): Promise<boolean> {
  if (!hasLspApi()) {
    return false
  }
  if (!(await ensureContextOpen(context))) {
    return false
  }
  // Compare against what the server acknowledged, so wait for an in-flight write first.
  await context.changePromise
  // Why: Monaco already gives us full-document content through onChange.
  // Reading the model again on completion/hover would copy large files on the
  // interactive request path even when no edit is pending.
  const content = context.content
  if (content !== context.lastSyncedContent) {
    if (context.changeTimer) {
      clearTimeout(context.changeTimer)
      context.changeTimer = null
    }
    await queueDocumentChange(context, content)
  }
  return true
}

function scheduleChange(context: LspModelContext, content: string): void {
  context.content = content
  if (!context.opened || context.status?.state !== 'available' || !hasLspApi()) {
    return
  }
  if (context.changeTimer) {
    clearTimeout(context.changeTimer)
  }
  context.changeTimer = setTimeout(() => {
    context.changeTimer = null
    void queueDocumentChange(context, content).catch(() => {})
  }, CHANGE_DEBOUNCE_MS)
}

// A failed request does not retire a live server, so the next request re-checks status and
// reopens right away. Only an unavailable status or a failed open waits for the retry delay.
export function markLspContextStale(context: LspModelContext): void {
  context.opened = false
  context.status = null
  context.nextOpenRetryAt = 0
}

export function retryLspContext(context: LspModelContext): Promise<boolean> {
  context.opened = false
  context.status = null
  context.nextOpenRetryAt = 0
  return ensureContextOpen(context)
}

function releaseEntry(monaco: Monaco, modelUri: string, entry: LspModelEntry): void {
  if (entry.references <= 0) {
    return
  }
  entry.references--
  if (entry.references > 0) {
    return
  }

  entry.disposed = true
  entry.context.released = true
  const isCurrentEntry = entriesByModelUri.get(modelUri) === entry
  if (isCurrentEntry) {
    entriesByModelUri.delete(modelUri)
    clearLspNavigationModels(modelUri)
  }
  if (entry.context.changeTimer) {
    clearTimeout(entry.context.changeTimer)
    entry.context.changeTimer = null
  }
  const pendingChange = entry.context.changePromise
  if (isCurrentEntry) {
    const model = monaco.editor.getModel(monaco.Uri.parse(modelUri))
    if (model) {
      monaco.editor.setModelMarkers(model, LSP_MARKER_OWNER, [])
    }
  }
  void entry.context.openPromise
    ?.then(async () => {
      await pendingChange?.catch(() => undefined)
      const currentEntry = entriesByModelUri.get(modelUri)
      if (currentEntry && sameDocumentIdentity(currentEntry.context, entry.context)) {
        return
      }
      if (entry.context.backendOpen && hasLspApi()) {
        entry.context.backendOpen = false
        await window.api.lsp.closeDocument(documentIdentityPayload(entry.context))
      }
    })
    .catch(() => {})
}

export function registerLspDocumentEntry(
  monaco: Monaco,
  args: LspDocumentContext & { modelUri: string }
): () => void {
  const existing = entriesByModelUri.get(args.modelUri)
  if (existing && sameDocumentIdentity(existing.context, args)) {
    existing.references++
    existing.context.content = args.content
    let released = false
    return () => {
      if (released) {
        return
      }
      released = true
      releaseEntry(monaco, args.modelUri, existing)
    }
  }
  if (existing) {
    // Why: Monaco providers are keyed only by model URI. If the same URI is
    // reused for a different backend identity, keeping both contexts would make
    // request routing ambiguous; replace the stale owner before opening a new one.
    while (existing.references > 0) {
      releaseEntry(monaco, args.modelUri, existing)
    }
  }

  const context: LspModelContext = {
    ...args,
    opened: false,
    backendOpen: false,
    released: false,
    status: null,
    lastSyncedContent: args.content,
    changeTimer: null,
    changePromise: null,
    openPromise: null,
    nextOpenRetryAt: 0,
    documentId: args.documentId ?? createDocumentId(args.modelUri)
  }
  const entry: LspModelEntry = {
    context,
    references: 1,
    disposed: false
  }
  entriesByModelUri.set(args.modelUri, entry)
  context.openPromise = openContext(context).catch(() => undefined)

  let released = false
  return () => {
    if (released) {
      return
    }
    released = true
    releaseEntry(monaco, args.modelUri, entry)
  }
}

export function updateMonacoLspDocumentContent(modelUri: string, content: string): void {
  const entry = entriesByModelUri.get(modelUri)
  if (!entry) {
    return
  }
  scheduleChange(entry.context, content)
}
