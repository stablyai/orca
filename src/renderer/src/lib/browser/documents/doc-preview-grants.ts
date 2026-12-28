import type { DocPreviewGrantRequest } from '../../../../../preload/api/document-preview/doc-preview-api'
import { basename, dirname, getRelativePathInsideRoot } from '@/lib/path'
import { runtimeEnvironmentIdOrLocalUnlessTwin } from '@/lib/workspace/ownership/worktree-runtime-owner'
import { toRuntimeWorktreeSelector } from '@/runtime/rpc/targets/runtime-worktree-selector'
import { chatScratchFileAddress } from '@/runtime/files/addressing/runtime-chat-scratch-file-address'
import type { AppState } from '@/store/types'
import { hasRecentUserGestureFor } from '@/runtime/rpc/calls/runtime-rpc-background-read'
import { parseRelayedWslHostEnvironmentId } from '../../../../../shared/remote-runtime/relay/relayed-wsl-host-id'

/** `location` is what the grant was minted for, so its readers and its share key stay on that host. */
export type DocPreviewGrantHandle = {
  grantId: string
  url: string
  /** Last allowed URL committed under this grant; survives idle unmount and dies with the grant. */
  lastUrl?: string
  location: DocPreviewGrantLocation
  requestKey?: string
}

type CachedDocPreviewGrant = {
  requestKey: string
  pending: Promise<DocPreviewGrantHandle>
}

/** Key by tab ID and release on close; StrictMode mount replay would revoke a mount-scoped grant beneath the surviving webview. */
const grantsByPreviewId = new Map<string, CachedDocPreviewGrant>()
const relayedWslPreviewIds = new Set<string>()

/** The page is filled in by `ensureDocPreviewGrant`, so the grant and its key name one surface. */
export type DocPreviewGrantLocation = Omit<DocPreviewGrantRequest, 'browserPageId' | 'wake'>

export function docPreviewGrantRequestKey(location: DocPreviewGrantLocation): string {
  return JSON.stringify(location)
}

export function buildDocPreviewGrantRequestFromOwner(
  worktreeId: string,
  filePath: string,
  worktreeRoot: string | null,
  environmentId: string | null
): DocPreviewGrantLocation | null {
  const worktreeRelativePath = getRelativePathInsideRoot(filePath, worktreeRoot)
  const root = dirname(filePath)
  if (!root || !environmentId) {
    return null
  }
  // Outside the workspace, a chat's scratch folder stands in for it: its host serves it as a root.
  const base =
    worktreeRoot && worktreeRelativePath
      ? {
          root: worktreeRoot,
          worktreeSelector: toRuntimeWorktreeSelector(worktreeId),
          relativePath: worktreeRelativePath
        }
      : chatScratchFileAddress(filePath)
  if (!base) {
    if (!worktreeRoot) {
      return null
    }
    return {
      owner: {
        kind: 'runtime',
        environmentId,
        worktreeSelector: toRuntimeWorktreeSelector(worktreeId),
        worktreeRoot,
        fileAccess: 'terminal-artifact'
      },
      requestBase: root,
      root,
      entryRelativePath: basename(filePath)
    }
  }
  return {
    owner: {
      kind: 'runtime',
      environmentId,
      worktreeSelector: base.worktreeSelector,
      worktreeRoot: base.root
    },
    requestBase: base.root,
    root,
    entryRelativePath: base.relativePath
  }
}

export function buildDocPreviewGrantRequest(
  state: AppState,
  worktreeId: string,
  filePath: string
): DocPreviewGrantLocation | null {
  const worktreeRoot = state.getKnownWorktreeById(worktreeId)?.path ?? null
  // Why: only a server reads remote files; a twin or a bare SSH host names none, so gets no grant.
  const environmentId = runtimeEnvironmentIdOrLocalUnlessTwin(state, worktreeId)
  return buildDocPreviewGrantRequestFromOwner(worktreeId, filePath, worktreeRoot, environmentId)
}

export function ensureDocPreviewGrant(
  previewId: string,
  location: DocPreviewGrantLocation,
  options?: { passive?: boolean; requestKey?: string | null }
): Promise<DocPreviewGrantHandle> {
  const requestKey = options?.requestKey ?? docPreviewGrantRequestKey(location)
  const existing = grantsByPreviewId.get(previewId)
  if (existing) {
    if (existing.requestKey === requestKey) {
      return existing.pending
    }
    releaseDocPreviewGrant(previewId)
  }
  const wake =
    options?.passive === true ? false : hasRecentUserGestureFor(location.owner.environmentId)
  const pending: Promise<DocPreviewGrantHandle> = window.api.docPreview
    .mintGrant({
      ...location,
      browserPageId: previewId,
      // Why: a preview restored at launch, waited on startup, or auto-recovered must not wake an idle host.
      wake
    })
    .then((minted) => ({ ...minted, location, requestKey }))
    .catch((error: unknown) => {
      // Delete only this entry: release/reopen may install a newer grant before rejection, and evicting it would prevent revocation.
      if (grantsByPreviewId.get(previewId)?.pending === pending) {
        grantsByPreviewId.delete(previewId)
        relayedWslPreviewIds.delete(previewId)
      }
      throw error
    })
  grantsByPreviewId.set(previewId, { requestKey, pending })
  if (parseRelayedWslHostEnvironmentId(location.owner.environmentId)) {
    relayedWslPreviewIds.add(previewId)
  } else {
    relayedWslPreviewIds.delete(previewId)
  }
  return pending
}

/**
 * Whether Reload must mint a fresh grant. A relayed WSL host's grant wakes only for its open,
 * so a page reloaded on the same grant can't wake a host the machine has since stopped; the Reload
 * click's gesture must mint a new one. A preview restored passively wakes this way too.
 */
export function docPreviewReloadRemints(previewId: string): boolean {
  return relayedWslPreviewIds.has(previewId)
}

export function releaseStaleDocPreviewGrant(previewId: string, requestKey: string | null): void {
  const existing = grantsByPreviewId.get(previewId)
  if (existing && existing.requestKey !== requestKey) {
    releaseDocPreviewGrant(previewId)
  }
}

export function releaseDocPreviewGrant(previewId: string): void {
  const existing = grantsByPreviewId.get(previewId)
  if (!existing) {
    return
  }
  grantsByPreviewId.delete(previewId)
  relayedWslPreviewIds.delete(previewId)
  void existing.pending
    .then((handle) => window.api.docPreview.revokeGrant(handle.grantId))
    .catch(() => {})
}
