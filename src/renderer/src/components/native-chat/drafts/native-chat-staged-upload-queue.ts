import { AGENT_SESSION_ATTACHMENT_UPLOAD_FILE_CONCURRENCY } from '../../../../../shared/agent-session/agent-session-attachment-upload-pipeline'
import { isAgentSessionAttachmentStorePath } from '../../../../../shared/agent-session/agent-session-attachments'
import {
  isAbsoluteChatPath,
  nativeChatTextAttachmentParts
} from '../../../../../shared/native-chat/attachments/native-chat-text-attachment-references'
import type { NativeChatComposerDraft } from './native-chat-composer-draft-storage'

const envQueues = new Map<
  string,
  { active: number; waiting: { id: string; start: () => void; cancel: () => void }[] }
>()
export const restoredDraftPaths = new Map<string, Set<string>>()
export const restoredHeldPaths = new Map<string, Set<string>>()
const stagedPathCounts = new Map<string, number>()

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

export const runWithUploadSlot = <T>(envId: string, id: string, task: () => Promise<T>) => {
  const q = envQueues.get(envId) ?? { active: 0, waiting: [] }
  envQueues.set(envId, q)
  const release = (): void => {
    const next = q.waiting.shift()
    if (next) {
      next.start()
    } else if ((q.active -= 1) === 0) {
      envQueues.delete(envId)
    }
  }
  if (q.active < AGENT_SESSION_ATTACHMENT_UPLOAD_FILE_CONCURRENCY) {
    q.active += 1
    return task().finally(release)
  }
  return new Promise<T>((resolve, reject) => {
    q.waiting.push({
      id,
      start: () => void task().then(resolve, reject).finally(release),
      cancel: () => reject(new Error('Upload cancelled.'))
    })
  })
}

export function abortQueuedStagedUpload(id: string): boolean {
  for (const q of envQueues.values()) {
    const i = q.waiting.findIndex((w) => w.id === id)
    if (i !== -1) {
      q.waiting.splice(i, 1)[0]?.cancel()
      return true
    }
  }
  return false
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
    void import('../attachments/uploads/native-chat-session-attachment-upload').then(
      ({ abortNativeChatSessionAttachmentUpload }) =>
        abortIds.forEach((id) => abortNativeChatSessionAttachmentUpload(id))
    )
  }
}

type StagedInput = {
  text: string
  attachments?: readonly { path: string; connectionId?: string | null }[]
}

const pickImages = (images: StagedInput['attachments'], ok: (p: string) => boolean) => [
  ...new Set(
    (images ?? []).flatMap((i) => (i.path && !i.connectionId && ok(i.path) ? [i.path] : []))
  )
]

const pickInputPaths = (input: StagedInput, ok: (p: string) => boolean): string[] => [
  ...new Set([
    ...pickImages(input.attachments, ok),
    ...nativeChatTextAttachmentParts(input.text, true, ok).flatMap((p) => (p.path ? [p.path] : []))
  ])
]

const isEligibleRestoredPath = (p: string): boolean =>
  isAbsoluteChatPath(p) && !isAgentSessionAttachmentStorePath(p)

export function noteRestoredNativeChatDraft(scope: string, draft?: NativeChatComposerDraft): void {
  const list = pickImages(draft?.images, isEligibleRestoredPath)
  void (list.length
    ? restoredDraftPaths.set(scope, new Set(list))
    : restoredDraftPaths.delete(scope))
}

export function noteRestoredNativeChatHeldInput(scope: string, input: StagedInput): void {
  const list = pickInputPaths(input, isEligibleRestoredPath)
  void (list.length ? restoredHeldPaths.set(scope, new Set(list)) : restoredHeldPaths.delete(scope))
}

export function addRestoredNativeChatDraftInput(scope: string, input: StagedInput): void {
  const list = pickInputPaths(input, isEligibleRestoredPath)
  if (!list.length) {
    return
  }
  const dest = restoredDraftPaths.get(scope) ?? new Set<string>()
  list.forEach((p) => dest.add(p))
  restoredDraftPaths.set(scope, dest)
}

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
  const [{ userNamedFileAccess }, { useAppStore }, { selectWorktreesByRepo }] = await Promise.all([
    import('@/lib/files/access/local-file-access'),
    import('@/store/index'),
    import('@/store/workspaces/catalog/workspace-record-fields')
  ])
  const root = worktreeId
    ? Object.values(selectWorktreesByRepo(useAppStore.getState()))
        .flat()
        .find((w) => w.id === worktreeId)?.path
    : undefined
  const dir = root ? norm(root) : ''
  const candidates = pickInputPaths(
    input,
    (p) =>
      Boolean(restoredDraft?.has(p) || restoredHeld?.has(p)) &&
      !alreadyStaged.has(p) &&
      !(dir && `${norm(p)}/`.startsWith(`${dir}/`))
  )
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
