import type { RemoteBrowserPageHandle } from '@/store/slices/browser/browser-slice-contract'

export class WebRuntimeBrowserCreateCancelledError extends Error {
  constructor() {
    super('The browser tab was closed before its create finished.')
    this.name = 'WebRuntimeBrowserCreateCancelledError'
  }
}

type CloseTarget = {
  environmentId: string
  worktreeId: string
  remotePageId: string
}

type PendingCreate = {
  environmentId: string
  provisionalPageId: string
  createdPageId?: string
  abort: AbortController
  closeHandledByPageId: Map<string, boolean>
  deferredShutdownCloses: Map<string, RemoteBrowserPageHandle>
}

const pendingByWorktree = new Map<string, Set<PendingCreate>>()

function knowsPage(create: PendingCreate, pageId: string): boolean {
  return create.provisionalPageId === pageId || create.createdPageId === pageId
}

export function trackWebRuntimeBrowserCreate(target: CloseTarget): {
  signal: AbortSignal
  identifyCreatedPage: (pageId: string) => void
  closeHandled: (pageId: string) => boolean
  deferredShutdownClose: (pageId: string) => RemoteBrowserPageHandle | undefined
  dispose: () => void
} {
  const { environmentId, worktreeId, remotePageId } = target
  const inWorktree = pendingByWorktree.get(worktreeId) ?? new Set<PendingCreate>()
  pendingByWorktree.set(worktreeId, inWorktree)
  const create: PendingCreate = {
    environmentId,
    provisionalPageId: remotePageId,
    abort: new AbortController(),
    closeHandledByPageId: new Map(),
    deferredShutdownCloses: new Map()
  }
  inWorktree.add(create)
  return {
    signal: create.abort.signal,
    identifyCreatedPage: (pageId) => {
      create.createdPageId = pageId
      if (create.closeHandledByPageId.has(pageId)) {
        create.abort.abort(new WebRuntimeBrowserCreateCancelledError())
      }
    },
    closeHandled: (pageId) => create.closeHandledByPageId.get(pageId) === true,
    deferredShutdownClose: (pageId) => create.deferredShutdownCloses.get(pageId),
    dispose: () => {
      if (inWorktree.delete(create) && inWorktree.size === 0) {
        pendingByWorktree.delete(worktreeId)
      }
    }
  }
}

function rememberClose(create: PendingCreate, pageId: string, hostCloseHandled: boolean): void {
  const handled = create.closeHandledByPageId.get(pageId) === true || hostCloseHandled
  create.closeHandledByPageId.set(pageId, handled)
}

export function recordWebRuntimeBrowserCreateUserClose(
  { environmentId, worktreeId, remotePageId }: CloseTarget,
  hostCloseHandled: boolean
): void {
  for (const create of pendingByWorktree.get(worktreeId) ?? []) {
    if (create.environmentId !== environmentId) {
      continue
    }
    const matches = knowsPage(create, remotePageId)
    // An older host may publish its page before returning the id. Only an exact reply matches it.
    if (matches || !create.createdPageId) {
      rememberClose(create, remotePageId, hostCloseHandled)
    }
    if (matches) {
      create.abort.abort(new WebRuntimeBrowserCreateCancelledError())
    }
  }
}

export function cancelWebRuntimeBrowserCreatesForWorktree(worktreeId: string): void {
  for (const create of pendingByWorktree.get(worktreeId) ?? []) {
    create.abort.abort(new WebRuntimeBrowserCreateCancelledError())
  }
}

/** Transfer the exact handle before teardown drops the row and its placement. */
export function deferWebRuntimeBrowserCloseForWorktreeShutdown(
  worktreeId: string,
  handle: RemoteBrowserPageHandle
): boolean {
  const pending = pendingByWorktree.get(worktreeId)
  if (!pending) {
    return false
  }
  const { environmentId, remotePageId } = handle
  for (const create of pending) {
    if (create.environmentId === environmentId && knowsPage(create, remotePageId)) {
      create.deferredShutdownCloses.set(remotePageId, handle)
      return true
    }
  }
  // Teardown already owns this adopted row if a late create reply names it.
  for (const create of pending) {
    if (create.environmentId === environmentId && !create.createdPageId) {
      rememberClose(create, remotePageId, true)
    }
  }
  return false
}
