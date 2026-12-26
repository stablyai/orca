import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'
import { readRuntimeFileRange } from '@/runtime/files/reads/runtime-file-range-client'
import {
  detectImageFileSignature,
  IMAGE_SIGNATURE_BYTES
} from '#shared/file-content/image-file-signature'
import { filePreviewExtension } from '#shared/file-preview/file-preview-kind'
import type { WindowsPathAccess } from '#shared/file-access/windows-path-access'
import {
  readBrowserAttachmentFile,
  releaseBrowserAttachmentFiles
} from '@/lib/files/drop/browser-attachment-files'
import { basename } from '@/lib/path'
import { userNamedFileAccess } from '@/lib/files/access/local-file-access'
import { AGENT_SESSION_ATTACHMENT_MAX_BYTES } from '../../../../../../shared/agent-session/agent-session-attachments'
import {
  addIntakeRefusals,
  type IntakeRefusalInput
} from '../uploads/native-chat-upload-refusal-copy'
import {
  nativeChatAttachFailedNotice,
  nativeChatAttachmentOwnerChangedNotice,
  nativeChatAttachmentUnreadableNotice
} from './native-chat-attachment-notices'
import type { NativeChatAttachmentOwner } from '@/store/native-chat/attachments/native-chat-attachment-owner'
import {
  stageNativeChatDraftFile,
  startNativeChatStagedUploads
} from '@/store/native-chat/drafts/native-chat-draft-attachment-staging'
import {
  BOT_GROUP_DRAFT_SCOPE_PREFIX,
  BOT_ITEM_COMMENT_DRAFT_SCOPE_PREFIX,
  nativeChatDraftScopeSupportsStagedRemoteUploads,
  structuredAgentSessionDraftScopeKey
} from '@/store/native-chat/drafts/native-chat-draft-scope'
import { DRAG_TEMP_COPY_TIMEOUT_MS } from '../../../../../../shared/file-import/native-file-drop-preparation'
import { isAgentInlineImagePath } from '../../../../../../shared/native-chat/input/composer/agent-inline-image-types'
import { nativeChatPendingAttachmentScope } from '@/store/native-chat/attachments/native-chat-pending-attachment-scopes'
import type {
  NativeChatAttachmentFocusOptions,
  NativeChatResolvedPathOptions
} from '../uploads/native-chat-resolved-path-ownership'
import {
  attachNativeChatSessionAttachmentPaths,
  type NativeChatPendingAttachmentChips,
  type NativeChatReservedAttachment
} from './native-chat-session-attachment-drop'
import {
  recordRemoteUploadOutcome,
  remoteUploadRefusalCategory
} from '@/diagnostics/telemetry/remote-outcome-telemetry'

// Matches libuv's default pool per batch; main queues concurrent batches beyond its 8 active slots.
const LOCAL_ATTACHMENT_INTAKE_CONCURRENCY = 4

class AttachmentReadTimeout extends Error {}

// A stalled UNC read shares the batch deadline. Preserve the original error for missing files.
async function readBeforeDeadline<T>(
  deadline: number | undefined,
  read: () => Promise<T>
): Promise<T> {
  if (deadline === undefined) {
    return read()
  }
  const remaining = deadline - performance.now()
  const result =
    remaining > 0
      ? await withTimeout(
          read().then(
            (value) => ({ value }),
            (error: unknown) => ({ error })
          ),
          remaining,
          null
        )
      : null
  if (!result) {
    throw new AttachmentReadTimeout('WSL attachment read timed out')
  }
  if ('error' in result) {
    throw result.error
  }
  return result.value
}

// The uploader also recognizes images dropped without an extension.
async function isExtensionlessImage(
  filePath: string,
  size: number,
  deadline: number | undefined
): Promise<boolean> {
  if (!size || filePreviewExtension(filePath)) {
    return false
  }
  const signature = new Uint8Array(Math.min(size, IMAGE_SIGNATURE_BYTES))
  const source = { target: { kind: 'local' as const }, filePath, access: userNamedFileAccess() }
  let offset = 0
  while (offset < signature.length) {
    const bytes = await readBeforeDeadline(deadline, () =>
      readRuntimeFileRange(source, offset, signature.length - offset)
    )
    signature.set(bytes, offset)
    offset += bytes.length
  }
  return detectImageFileSignature(signature) !== null
}

type ReadableAttachment = NativeChatReservedAttachment & {
  hostPath?: string
  isDirectory?: boolean
}

type FileRefusal = Exclude<IntakeRefusalInput, { kind: 'old-host' }>

type LocalAttachmentEntryOutcome =
  | { kind: 'readable'; entry: ReadableAttachment }
  | { kind: 'upload'; entry: NativeChatReservedAttachment }
  | {
      kind: 'refused'
      refusal: FileRefusal
      entry: NativeChatReservedAttachment
    }
  | { kind: 'failed'; name: string; entry: NativeChatReservedAttachment }

function refusedEntry(
  entry: NativeChatReservedAttachment,
  kind: FileRefusal['kind']
): LocalAttachmentEntryOutcome {
  return { kind: 'refused', entry, refusal: { kind, name: basename(entry.path) } }
}

type LocalIntake = {
  reserved: NativeChatReservedAttachment[]
  owner: NativeChatAttachmentOwner
  wsl?: WindowsPathAccess | null
  draftScopeKey?: string
  chips: NativeChatPendingAttachmentChips
  options?: NativeChatAttachmentFocusOptions
  claimedPaths: Set<string>
  alreadyStoredChatImagePaths?: ReadonlySet<string>
  isAbandoned: () => boolean
  ownerStillCurrent: () => boolean
  attachResolvedPaths: (
    paths: string[],
    connectionId?: string | null,
    options?: NativeChatResolvedPathOptions
  ) => void
  setNotice: (notice: string | null) => void
}

function uploadFiles(
  args: LocalIntake,
  pending: NativeChatReservedAttachment[],
  setNotice: LocalIntake['setNotice']
) {
  if (args.owner.kind !== 'runtime-session' || pending.length === 0) {
    return
  }
  return attachNativeChatSessionAttachmentPaths({ ...args, pending, owner: args.owner, setNotice })
}

export async function attachNativeChatLocalAttachmentPaths(args: LocalIntake): Promise<void> {
  const {
    reserved,
    owner,
    draftScopeKey,
    chips,
    options,
    claimedPaths,
    alreadyStoredChatImagePaths,
    isAbandoned,
    ownerStillCurrent,
    attachResolvedPaths,
    setNotice
  } = args
  const botDraft =
    owner.kind === 'runtime-session' &&
    (draftScopeKey?.startsWith(BOT_ITEM_COMMENT_DRAFT_SCOPE_PREFIX) ||
      draftScopeKey?.startsWith(BOT_GROUP_DRAFT_SCOPE_PREFIX))
  const eagerUpload =
    owner.kind === 'runtime-session' &&
    (!draftScopeKey || !nativeChatDraftScopeSupportsStagedRemoteUploads(draftScopeKey))
  let uploadNotice: string | null = null
  const reportUpload = (notice: string | null) => {
    uploadNotice = notice
    setNotice(notice)
  }
  let uploading: Promise<void> | undefined
  let pending = reserved
  try {
    // Bot documents can upload while the worker pool checks images and files on the distro.
    if (botDraft) {
      if (args.wsl && isAbandoned()) {
        return
      }
      if (args.wsl && !ownerStillCurrent()) {
        setNotice(nativeChatAttachmentOwnerChangedNotice())
        return
      }
      const files: NativeChatReservedAttachment[] = []
      pending = []
      for (const entry of reserved) {
        if (isAgentInlineImagePath(entry.path) || args.wsl?.fromWindows(entry.path)) {
          pending.push(entry)
        } else {
          files.push(entry)
        }
      }
      uploading = uploadFiles(args, files, reportUpload)
    }
    if (pending.length === 0) {
      return
    }
    const readable: ReadableAttachment[] = []
    const eager: NativeChatReservedAttachment[] = []
    const refused: FileRefusal[] = []
    const failedNames: string[] = []
    let imageDeadline: number | undefined
    const deadline = args.wsl ? performance.now() + DRAG_TEMP_COPY_TIMEOUT_MS : undefined
    const outcomes = Array.from<LocalAttachmentEntryOutcome | undefined>({ length: pending.length })
    let nextIndex = 0
    const workerCount = Math.min(LOCAL_ATTACHMENT_INTAKE_CONCURRENCY, pending.length)
    const runWorker = async (): Promise<void> => {
      while (nextIndex < pending.length) {
        if (isAbandoned() || !ownerStillCurrent()) {
          return
        }
        const index = nextIndex
        nextIndex += 1
        const entry = pending[index]
        if (!entry) {
          continue
        }
        const browserFile = readBrowserAttachmentFile(entry.path)
        const hostPath = !browserFile && args.wsl?.fromWindows(entry.path)
        const image = isAgentInlineImagePath(entry.path)
        if (eagerUpload && !hostPath) {
          outcomes[index] = { kind: 'upload', entry }
          continue
        }
        const localImage =
          !browserFile && owner.kind === 'local' && Boolean(owner.structuredSessionId) && image
        if (localImage) {
          if (alreadyStoredChatImagePaths?.has(entry.path)) {
            outcomes[index] = { kind: 'readable', entry }
            continue
          }
          imageDeadline ??= performance.now() + DRAG_TEMP_COPY_TIMEOUT_MS
          const remainingMs = Math.ceil(imageDeadline - performance.now())
          const result =
            remainingMs > 0
              ? await window.api.fs
                  .storeLocalChatImage(entry.path, remainingMs)
                  .catch(() => ({ ok: false as const, reason: 'failed' as const }))
              : { ok: false as const, reason: 'failed' as const }
          if (result.ok) {
            outcomes[index] = { kind: 'readable', entry: { ...entry, path: result.path } }
          } else if (result.reason === 'failed') {
            outcomes[index] = { kind: 'failed', name: basename(entry.path), entry }
          } else {
            outcomes[index] = refusedEntry(entry, result.reason)
          }
          continue
        }
        try {
          // Check the registered share, including when Explorer supplied a namespaced path.
          const localPath = (hostPath && args.wsl?.toWindows(hostPath)) || entry.path
          const stats = browserFile
            ? { size: browserFile.size, isDirectory: false, mode: undefined }
            : await readBeforeDeadline(deadline, () =>
                window.api.fs.stat({ filePath: localPath, access: userNamedFileAccess() })
              )
          if (stats.mode !== undefined && !stats.isDirectory && (stats.mode & 0o444) === 0) {
            outcomes[index] = refusedEntry(entry, 'permission-denied')
            continue
          }
          // A folder named shots.png is still a reference, and has no bytes to upload.
          if (
            hostPath &&
            (stats.isDirectory ||
              (!image && !(await isExtensionlessImage(localPath, stats.size, deadline))))
          ) {
            outcomes[index] = {
              kind: 'readable',
              entry: { ...entry, hostPath, isDirectory: stats.isDirectory }
            }
            continue
          }
          if (eagerUpload) {
            outcomes[index] = { kind: 'upload', entry }
            continue
          }
          if (owner.kind === 'runtime-session' && stats.size > AGENT_SESSION_ATTACHMENT_MAX_BYTES) {
            outcomes[index] = refusedEntry(entry, 'over-limit')
            continue
          }
          outcomes[index] = { kind: 'readable', entry }
        } catch (err) {
          if (err instanceof AttachmentReadTimeout) {
            outcomes[index] = refusedEntry(entry, 'timed-out')
            continue
          }
          const msg = err instanceof Error ? err.message : String(err ?? '')
          const kind = /\bENOENT\b|no such file/i.test(msg) ? 'missing' : 'permission-denied'
          outcomes[index] = refusedEntry(entry, kind)
        }
      }
    }
    await Promise.all(Array.from({ length: workerCount }, () => runWorker()))
    if (isAbandoned()) {
      return
    }
    // A transient owner change can stop all workers before the final owner check.
    if (nextIndex < pending.length || !ownerStillCurrent()) {
      setNotice(nativeChatAttachmentOwnerChangedNotice())
      return
    }
    for (const outcome of outcomes) {
      if (!outcome) {
        continue
      }
      if (outcome.kind === 'upload') {
        eager.push(outcome.entry)
      } else if (outcome.kind === 'readable') {
        // Only files qualify for an image conversion fallback notice.
        if (!outcome.entry.isDirectory) {
          claimedPaths.add(outcome.entry.path)
        }
        readable.push(outcome.entry)
      } else if (outcome.kind === 'refused') {
        refused.push(outcome.refusal)
        if (
          chips.drop(outcome.entry.chipId) &&
          owner.kind === 'runtime-session' &&
          (outcome.refusal.kind === 'over-limit' ||
            isAgentInlineImagePath(outcome.entry.path) ||
            !args.wsl?.fromWindows(outcome.entry.path))
        ) {
          recordRemoteUploadOutcome(false, remoteUploadRefusalCategory(outcome.refusal.kind))
        }
        releaseBrowserAttachmentFiles([outcome.entry.path])
      } else {
        failedNames.push(outcome.name)
        chips.drop(outcome.entry.chipId)
      }
    }
    if (draftScopeKey) {
      if (refused.length > 0) {
        addIntakeRefusals(draftScopeKey, refused)
      }
    } else {
      refused.forEach(({ name }) => failedNames.push(name))
    }
    if (eager.length) {
      uploading = uploadFiles(args, eager, reportUpload)
    }
    // The eager uploads and the insertion now clean up only their own chips.
    pending = []
    if (readable.length === 0) {
      if (failedNames.length > 0) {
        setNotice(nativeChatAttachFailedNotice(failedNames))
      }
      return
    }
    const retainedPaths = new Set<string>()
    attachResolvedPaths(
      readable.map(({ path, hostPath }) => hostPath ?? path),
      undefined,
      {
        ...options,
        destinationIsCurrent: ownerStillCurrent,
        operation: {
          apply: (insertReferences) => {
            const completion = { focus: false, insertReferences }
            let attached = false
            const stagingScope =
              owner.kind === 'local'
                ? owner.stagingScope
                : owner.kind === 'runtime-session'
                  ? (draftScopeKey ?? structuredAgentSessionDraftScopeKey(owner.sessionId))
                  : undefined
            const uploads = new Map<string, string[]>()
            for (const { path, chipId, hostPath } of readable) {
              const scope =
                !hostPath && stagingScope
                  ? nativeChatPendingAttachmentScope(stagingScope, chipId)
                  : null
              const retained =
                !hostPath && (botDraft || isAgentInlineImagePath(path))
                  ? chips.resolve(chipId, path, undefined, completion)
                  : chips.attachReferences([{ id: chipId, path: hostPath ?? path }], completion)
              if (retained && scope) {
                retainedPaths.add(path)
                stageNativeChatDraftFile(scope, path)
                if (owner.kind === 'runtime-session') {
                  const batch = uploads.get(scope) ?? []
                  batch.push(path)
                  uploads.set(scope, batch)
                }
              }
              attached = retained || attached
            }
            if (owner.kind === 'runtime-session') {
              uploads.forEach((paths, s) => void startNativeChatStagedUploads(s, owner, paths))
            }
            // An IME can defer this insertion until after the sibling upload has failed.
            const notice =
              uploadNotice ??
              (failedNames.length ? nativeChatAttachFailedNotice(failedNames) : null)
            if (notice) {
              queueMicrotask(() => setNotice(notice))
            }
            return attached
          },
          cancel: () => {
            readable.forEach(({ chipId }) => chips.drop(chipId))
            releaseBrowserAttachmentFiles(
              readable.filter(({ path }) => !retainedPaths.has(path)).map(({ path }) => path)
            )
          }
        }
      }
    )
  } catch {
    setNotice(nativeChatAttachmentUnreadableNotice())
  } finally {
    for (const { chipId } of pending) {
      chips.drop(chipId)
    }
    if (uploading) {
      await uploading
    }
  }
}
