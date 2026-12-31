import { useCallback, useSyncExternalStore } from 'react'
import { isWindowsDesktopClient } from '@/lib/files/os-open/windows-path-access'
import { parseWslUncPath } from '#shared/file-access/wsl-paths'
import { createHostUploadLimit } from '#shared/file-access/wsl-read-limit'
import { AGENT_SESSION_ATTACHMENT_UPLOAD_FILE_CONCURRENCY } from '../../../../../shared/agent-session/agent-session-attachment-upload-pipeline'
import {
  CODEX_AUDIO_FILE,
  isAgentSessionAttachmentStorePath
} from '../../../../../shared/agent-session/agent-session-attachments'
import {
  type ChatAttachmentSpan,
  isAbsoluteChatPath,
  nativeChatTextAttachmentParts
} from '../../../../../shared/native-chat/attachments/native-chat-text-attachment-references'
import type { NativeChatComposerDraft } from './native-chat-composer-draft-storage'

const limit = AGENT_SESSION_ATTACHMENT_UPLOAD_FILE_CONCURRENCY
// Allow one other distro and keep local transfers moving if both stall.
const withHostSlot = createHostUploadLimit(limit + 2, limit, limit)
const waiting = new Map<string, AbortController>()
export const restoredDraftPaths = new Map<string, Set<string>>()
export const restoredHeldPaths = new Map<string, Set<string>>()
const EMPTY_STAGED_PATHS: ReadonlySet<string> = new Set()
const stagedPathCounts = new Map<string, number>()
const stagedScopePaths = new Map<string, ReadonlySet<string>>()
const scopeListeners = new Map<string, Set<() => void>>()

export function syncStagedScopePaths(scope: string, paths?: ReadonlySet<string>): void {
  void (paths?.size ? stagedScopePaths.set(scope, new Set(paths)) : stagedScopePaths.delete(scope))
  scopeListeners.get(scope)?.forEach((listener) => listener())
}

export const isNativeChatStagedFileInScope = (s: string | null | undefined, p: string): boolean =>
  Boolean(s && stagedScopePaths.get(s)?.has(p))

function subscribeStagedScope(scope: string | null | undefined, listener: () => void): () => void {
  if (!scope) {
    return () => {}
  }
  const set = scopeListeners.get(scope) ?? new Set<() => void>()
  scopeListeners.set(scope, set)
  set.add(listener)
  return () => {
    set.delete(listener)
    void (!set.size && scopeListeners.delete(scope))
  }
}

export function useNativeChatStagedScopePaths(
  scope: string | null | undefined
): ReadonlySet<string> {
  const subscribe = useCallback(
    (listener: () => void) => subscribeStagedScope(scope, listener),
    [scope]
  )
  const snap = useCallback(
    () => (scope ? (stagedScopePaths.get(scope) ?? EMPTY_STAGED_PATHS) : EMPTY_STAGED_PATHS),
    [scope]
  )
  return useSyncExternalStore(subscribe, snap, () => EMPTY_STAGED_PATHS)
}

export function useIsNativeChatStagedFileInScope(
  scope: string | null | undefined,
  path: string
): boolean {
  const subscribe = useCallback(
    (listener: () => void) => subscribeStagedScope(scope, listener),
    [scope]
  )
  const snap = useCallback(() => isNativeChatStagedFileInScope(scope, path), [path, scope])
  return useSyncExternalStore(subscribe, snap, () => false)
}

export const adjustTrackedPath = (paths: Set<string>, p: string, add: boolean): void => {
  if (!(add ? !paths.has(p) : paths.delete(p))) {
    return
  }
  if (add) {
    paths.add(p)
  }
  const n = (stagedPathCounts.get(p) ?? 0) + (add ? 1 : -1)
  void (n > 0 ? stagedPathCounts.set(p, n) : stagedPathCounts.delete(p))
}
export const hasTrackedStagedPath = (p: string): boolean => (stagedPathCounts.get(p) ?? 0) > 0

export async function stagedUploadDistroFor(paths: readonly string[]) {
  if (!isWindowsDesktopClient()) {
    return () => undefined
  }
  const drives = new Map<string, string>()
  if (paths.some((path) => /^[a-z]:[\\/]/i.test(path))) {
    // Match main's read lanes, including retained guesses. Never start a new classification.
    const known = await globalThis.window?.api?.wslDriveProject
      ?.mappedDrives?.([], { knownOnly: true, forReadLimit: true })
      .catch(() => [])
    for (const { letter, share } of known ?? []) {
      const distro = share && parseWslUncPath(share)?.distro
      if (distro) {
        drives.set(letter.toUpperCase(), distro)
      }
    }
  }
  return (path: string) =>
    path[1] === ':' ? drives.get(path[0].toUpperCase()) : parseWslUncPath(path)?.distro
}

export async function runWithUploadSlot<T>(
  envId: string,
  id: string,
  distro: string | undefined,
  task: () => Promise<T>
): Promise<T> {
  const controller = new AbortController()
  waiting.set(id, controller)
  try {
    return await withHostSlot(
      envId,
      distro,
      () => {
        waiting.delete(id)
        return task()
      },
      controller.signal
    )
  } finally {
    waiting.delete(id)
  }
}

export function abortQueuedStagedUpload(id: string): boolean {
  const queued = waiting.get(id)
  queued?.abort(new Error('Upload cancelled.'))
  return Boolean(queued)
}

export function abortStagedUploadRequests(
  activeRequests: Map<string, Set<string>>,
  paths: readonly string[]
): void {
  const abortIds: string[] = []
  for (const path of paths) {
    activeRequests.get(path)?.forEach((id) => {
      if (!abortQueuedStagedUpload(id)) {
        abortIds.push(id)
      }
    })
    activeRequests.delete(path)
  }
  if (abortIds.length) {
    void import('@/store/native-chat/attachments/native-chat-session-attachment-upload').then(
      ({ abortNativeChatSessionAttachmentUpload }) =>
        abortIds.forEach((id) => abortNativeChatSessionAttachmentUpload(id))
    )
  }
}

export type StagedUploadPrepareControls = {
  pickedAudio?: readonly ChatAttachmentSpan[]
  codexAudio?: boolean
  onProgress?: () => void
  signal?: AbortSignal
}

export type StagedInput = {
  text: string
  attachments?: readonly { path: string; connectionId?: string | null }[]
}

const pickImages = (images: StagedInput['attachments'], ok: (p: string) => boolean) => [
  ...new Set(
    (images ?? []).flatMap((i) => (i.path && !i.connectionId && ok(i.path) ? [i.path] : []))
  )
]

const isEligibleRestoredPath = (p: string): boolean =>
  isAbsoluteChatPath(p) && !isAgentSessionAttachmentStorePath(p)

export function noteRestoredNativeChatDraft(scope: string, draft?: NativeChatComposerDraft): void {
  const list = pickImages(draft?.images, isEligibleRestoredPath)
  void (list.length
    ? restoredDraftPaths.set(scope, new Set(list))
    : restoredDraftPaths.delete(scope))
}

export function noteRestoredNativeChatHeldImages(
  scope: string,
  images?: StagedInput['attachments']
): void {
  const list = pickImages(images, isEligibleRestoredPath)
  void (list.length ? restoredHeldPaths.set(scope, new Set(list)) : restoredHeldPaths.delete(scope))
}

export function addRestoredNativeChatDraftImages(scope: string, paths: readonly string[]): void {
  const list = [...new Set(paths.filter((p) => p && isEligibleRestoredPath(p)))]
  if (!list.length) {
    return
  }
  const dest = restoredDraftPaths.get(scope) ?? new Set<string>()
  list.forEach((p) => dest.add(p))
  restoredDraftPaths.set(scope, dest)
}

export const isRestoredNativeChatDraftPath = (scope: string, path: string): boolean =>
  restoredDraftPaths.get(scope)?.has(path) ?? false

export const hasRestoredNativeChatDraftPaths = (scope: string): boolean =>
  (restoredDraftPaths.get(scope)?.size ?? 0) > 0 || (restoredHeldPaths.get(scope)?.size ?? 0) > 0

export function moveRestoredNativeChatPaths(from: string, to: string): void {
  for (const map of [restoredDraftPaths, restoredHeldPaths]) {
    const restored = map.get(from)
    if (restored) {
      const dest = map.get(to) ?? new Set<string>()
      restored.forEach((p) => dest.add(p))
      map.set(to, dest)
      map.delete(from)
    }
  }
}

export function clearRestoredNativeChatPaths(scope: string): void {
  restoredDraftPaths.delete(scope)
  restoredHeldPaths.delete(scope)
}

const norm = (p: string): string => {
  const s = p.replace(/\\/g, '/').replace(/\/+$/, '')
  return /^[a-zA-Z]:\//.test(s) ? s.toLowerCase() : s
}

/** Existing regular client files from a restored remote draft, excluding host store and remote worktree. */
export async function resolveRestoredRemoteClientFiles(
  scope: string,
  input: StagedInput,
  alreadyStaged: ReadonlySet<string>,
  worktreeId?: string
): Promise<string[]> {
  const restoredDraft = restoredDraftPaths.get(scope)
  const restoredHeld = restoredHeldPaths.get(scope)
  const stat = typeof window === 'undefined' ? undefined : window.api?.fs?.stat
  if ((!restoredDraft?.size && !restoredHeld?.size) || !stat) {
    return []
  }
  let candidates = pickImages(
    input.attachments,
    (p) => Boolean(restoredDraft?.has(p) || restoredHeld?.has(p)) && !alreadyStaged.has(p)
  )
  if (!candidates.length) {
    return []
  }
  const { userNamedFileAccess } = await import('@/lib/files/access/local-file-access')
  let dir = ''
  if (worktreeId) {
    const [{ useAppStore }, { selectWorktreesByRepo }] = await Promise.all([
      import('@/store/index'),
      import('@/store/workspaces/catalog/workspace-record-fields')
    ])
    const root = Object.values(selectWorktreesByRepo(useAppStore.getState()))
      .flat()
      .find((w) => w.id === worktreeId)?.path
    dir = root ? norm(root) : ''
    if (dir) {
      candidates = candidates.filter((p) => !`${norm(p)}/`.startsWith(`${dir}/`))
      if (!candidates.length) {
        return []
      }
    }
  }
  return (
    await Promise.all(
      candidates.map((filePath) =>
        stat({ filePath, access: userNamedFileAccess() }).then(
          (i) => (i.isDirectory ? null : filePath),
          () => null
        )
      )
    )
  ).filter((p): p is string => p !== null)
}

export function stagedInputPaths(
  paths: ReadonlySet<string> | undefined,
  input?: StagedInput,
  pickedAudio?: readonly ChatAttachmentSpan[]
): string[] {
  if (!paths || !input) {
    return [...(paths ?? [])]
  }
  const referenced = new Set(
    nativeChatTextAttachmentParts(input.text, true, (path) => paths.has(path)).flatMap((part) =>
      part.path ? [part.path] : []
    )
  )
  return [...paths].filter(
    (path) =>
      input.attachments?.some((image) => image.path === path) ||
      (referenced.has(path) &&
        (!pickedAudio || !CODEX_AUDIO_FILE.test(path) || pickedAudio.some((p) => p.path === path)))
  )
}
