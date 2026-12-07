import { AGENT_SESSION_ATTACHMENT_UPLOAD_FILE_CONCURRENCY } from '../../../../../shared/agent-session/agent-session-attachment-upload-pipeline'
import { isAgentSessionAttachmentStorePath } from '../../../../../shared/agent-session/agent-session-attachments'
import {
  isAbsoluteChatPath,
  nativeChatTextAttachmentParts
} from '../../../../../shared/native-chat/attachments/native-chat-text-attachment-references'
import { userNamedFileAccess } from '@/lib/files/access/local-file-access'
import { useAppStore } from '@/store/index'
import type { NativeChatComposerDraft } from './native-chat-composer-draft-storage'

const envQueues = new Map<
  string,
  { active: number; waiting: { requestId: string; start: () => void; cancel: () => void }[] }
>()
const restoredDraftPaths = new Map<string, Set<string>>()
const stagedPathCounts = new Map<string, number>()

export function trackStagedPathAdded(paths: Set<string>, path: string): void {
  if (!paths.has(path)) {
    paths.add(path)
    stagedPathCounts.set(path, (stagedPathCounts.get(path) ?? 0) + 1)
  }
}

export function trackStagedPathDeleted(paths: Set<string>, path: string): void {
  if (!paths.delete(path)) {
    return
  }
  const next = (stagedPathCounts.get(path) ?? 1) - 1
  if (next > 0) {
    stagedPathCounts.set(path, next)
  } else {
    stagedPathCounts.delete(path)
  }
}

export const hasTrackedStagedPath = (path: string): boolean => (stagedPathCounts.get(path) ?? 0) > 0

export function runWithUploadSlot<T>(
  environmentId: string,
  requestId: string,
  task: () => Promise<T>
): Promise<T> {
  const queue = envQueues.get(environmentId) ?? { active: 0, waiting: [] }
  envQueues.set(environmentId, queue)
  const release = (): void => {
    queue.active -= 1
    const next = queue.waiting.shift()
    if (next) {
      queue.active += 1
      next.start()
    } else if (queue.active === 0 && envQueues.get(environmentId) === queue) {
      envQueues.delete(environmentId)
    }
  }
  if (queue.active < AGENT_SESSION_ATTACHMENT_UPLOAD_FILE_CONCURRENCY) {
    queue.active += 1
    return task().finally(release)
  }
  return new Promise<T>((resolve, reject) => {
    queue.waiting.push({
      requestId,
      start: () => {
        task().then(resolve, reject).finally(release)
      },
      cancel: () => reject(new Error('Upload cancelled.'))
    })
  })
}

export function abortQueuedStagedUpload(requestId: string): boolean {
  for (const [envId, queue] of envQueues) {
    const index = queue.waiting.findIndex((item) => item.requestId === requestId)
    if (index !== -1) {
      const [removed] = queue.waiting.splice(index, 1)
      if (queue.active === 0 && queue.waiting.length === 0) {
        envQueues.delete(envId)
      }
      removed?.cancel()
      return true
    }
  }
  return false
}

export function noteRestoredNativeChatDraft(scope: string, draft?: NativeChatComposerDraft): void {
  if (!draft) {
    restoredDraftPaths.delete(scope)
    return
  }
  const paths = new Set<string>()
  for (const image of draft.images) {
    if (image.path && !image.connectionId && !isAgentSessionAttachmentStorePath(image.path)) {
      paths.add(image.path)
    }
  }
  for (const part of nativeChatTextAttachmentParts(
    draft.text,
    true,
    (path) => isAbsoluteChatPath(path) && !isAgentSessionAttachmentStorePath(path)
  )) {
    if (part.path) {
      paths.add(part.path)
    }
  }
  if (paths.size) {
    restoredDraftPaths.set(scope, paths)
  } else {
    restoredDraftPaths.delete(scope)
  }
}

export const hasRestoredNativeChatDraftPaths = (scope: string): boolean =>
  (restoredDraftPaths.get(scope)?.size ?? 0) > 0

export function moveRestoredNativeChatDraftPaths(from: string, to: string): void {
  const restored = restoredDraftPaths.get(from)
  if (restored) {
    const dest = restoredDraftPaths.get(to) ?? new Set<string>()
    restored.forEach((p) => dest.add(p))
    restoredDraftPaths.set(to, dest)
    restoredDraftPaths.delete(from)
  }
}

export const clearRestoredNativeChatDraftPaths = (scope: string): void => {
  restoredDraftPaths.delete(scope)
}

function normalizeDirPrefix(dirPath: string | undefined): string {
  const normalized = dirPath?.replace(/\\/g, '/').replace(/\/+$/, '') ?? ''
  return /^[a-zA-Z]:\//.test(normalized) ? normalized.toLowerCase() : normalized
}

function isInsideDir(filePath: string, normalizedDir: string): boolean {
  if (!normalizedDir) {
    return false
  }
  const normalized = filePath.replace(/\\/g, '/')
  const comparable = /^[a-zA-Z]:\//.test(normalized) ? normalized.toLowerCase() : normalized
  return `${comparable}/`.startsWith(`${normalizedDir}/`)
}

/** Existing regular client files from a restored remote draft, excluding the host store and remote worktree. */
export async function resolveRestoredRemoteClientFiles(
  scope: string,
  input: { text: string; attachments?: readonly { path: string; connectionId?: string | null }[] },
  alreadyStaged: ReadonlySet<string>,
  worktreeId?: string
): Promise<string[]> {
  const restored = restoredDraftPaths.get(scope)
  const stat = typeof window === 'undefined' ? undefined : window.api?.fs?.stat
  if (!restored?.size || !stat) {
    return []
  }
  const root = worktreeId
    ? Object.values(useAppStore.getState().worktreesByRepo)
        .flat()
        .find((w) => w.id === worktreeId)?.path
    : undefined
  const dir = normalizeDirPrefix(root)
  const isCandidate = (path: string): boolean =>
    restored.has(path) &&
    !alreadyStaged.has(path) &&
    isAbsoluteChatPath(path) &&
    !isAgentSessionAttachmentStorePath(path) &&
    !isInsideDir(path, dir)
  const candidates = [
    ...new Set([
      ...(input.attachments ?? [])
        .filter((image) => image.path && !image.connectionId && isCandidate(image.path))
        .map((image) => image.path),
      ...nativeChatTextAttachmentParts(input.text, true, isCandidate).flatMap((part) =>
        part.path ? [part.path] : []
      )
    ])
  ]
  if (!candidates.length) {
    return []
  }
  const checked = await Promise.all(
    candidates.map(async (filePath) => {
      try {
        const info = await stat({ filePath, access: userNamedFileAccess() })
        return info.isDirectory ? null : filePath
      } catch {
        return null
      }
    })
  )
  return checked.filter((path): path is string => path !== null)
}
