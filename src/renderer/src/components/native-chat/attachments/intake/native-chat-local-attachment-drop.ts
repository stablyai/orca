import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'
import {
  readRuntimeFileChunk,
  readRuntimeFileRange
} from '@/runtime/files/reads/runtime-file-range-client'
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
import {
  AGENT_SESSION_ATTACHMENT_MAX_BYTES,
  AGENT_SESSION_ATTACHMENT_UPLOAD_MAX_BYTES
} from '../../../../../../shared/agent-session/agent-session-attachments'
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
import {
  hasNativeChatPendingAttachment,
  nativeChatPendingAttachmentScope
} from '@/store/native-chat/attachments/native-chat-pending-attachment-scopes'
import type {
  NativeChatAttachmentFocusOptions,
  NativeChatResolvedPathOptions
} from '../uploads/native-chat-resolved-path-ownership'
import {
  attachNativeChatSessionAttachmentPaths,
  type NativeChatPendingAttachmentChips,
  type NativeChatReservedAttachment,
  type NativeChatUploadNoticeHandler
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

// Metadata can be visible even when opening the document is denied.
async function isWslDocument(
  filePath: string,
  size: number,
  deadline: number | undefined
): Promise<boolean> {
  const source = { target: { kind: 'local' as const }, filePath, access: userNamedFileAccess() }
  if (!size || filePreviewExtension(filePath)) {
    await readBeforeDeadline(deadline, () => readRuntimeFileChunk(source, null, 0, 1))
    return true
  }
  // The uploader also recognizes images dropped without an extension.
  const signature = new Uint8Array(Math.min(size, IMAGE_SIGNATURE_BYTES))
  let offset = 0
  while (offset < signature.length) {
    const bytes = await readBeforeDeadline(deadline, () =>
      readRuntimeFileRange(source, offset, signature.length - offset)
    )
    signature.set(bytes, offset)
    offset += bytes.length
  }
  return detectImageFileSignature(signature) === null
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
  kind: FileRefusal['kind'],
  maxBytes?: number
): LocalAttachmentEntryOutcome {
  const name = basename(entry.path)
  return { kind: 'refused', entry, refusal: { kind, name, ...(maxBytes ? { maxBytes } : {}) } }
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
  restoreUploadNotice?: (notice: string) => void
}

function uploadFiles(
  args: LocalIntake,
  pending: NativeChatReservedAttachment[],
  setNotice: NativeChatUploadNoticeHandler
) {
  if (args.owner.kind !== 'runtime-session' || pending.length === 0) {
    return
  }
  return attachNativeChatSessionAttachmentPaths({ ...args, pending, owner: args.owner, setNotice })
}

function readRefusalKind(error: unknown): FileRefusal['kind'] {
  if (error instanceof AttachmentReadTimeout) {
    return 'timed-out'
  }
  const message = error instanceof Error ? error.message : String(error ?? '')
  return /\bENOENT\b|no such file/i.test(message) ? 'missing' : 'permission-denied'
}

async function checkPendingAttachments(
  args: LocalIntake,
  pending: readonly NativeChatReservedAttachment[],
  eagerUpload: boolean
) {
  const { owner, wsl, alreadyStoredChatImagePaths, isAbandoned, ownerStillCurrent } = args
  let imageDeadline: number | undefined
  const deadline = wsl ? performance.now() + DRAG_TEMP_COPY_TIMEOUT_MS : undefined
  const outcomes = Array.from<LocalAttachmentEntryOutcome | undefined>({ length: pending.length })
  // Keep one libuv worker available for other files if the WSL share stalls.
  const hostPaths = wsl && pending.map(({ path }) => wsl.fromWindows(path))
  const onDistro: number[] = []
  const local: number[] = []
  for (let i = pending.length - 1; i >= 0; i -= 1) {
    const queue = hostPaths?.[i] ? onDistro : local
    queue.push(i)
  }
  const workerCount = Math.min(LOCAL_ATTACHMENT_INTAKE_CONCURRENCY, pending.length)
  const runWorker = async (localOnly: boolean): Promise<void> => {
    while (local.length || (!localOnly && onDistro.length)) {
      if (isAbandoned() || !ownerStillCurrent()) {
        return
      }
      const index = (localOnly ? undefined : onDistro.pop()) ?? local.pop()
      if (index === undefined) {
        return
      }
      let entry = pending[index]
      if (!entry) {
        continue
      }
      if (entry.drive) {
        const drive = await entry.drive
        if (!drive) {
          // Local stat can rewrite an unconfirmed UNC mount. Let the staged uploader check it.
          outcomes[index] = { kind: 'readable', entry }
          continue
        }
        entry = { ...entry, path: drive }
      }
      const browserFile = readBrowserAttachmentFile(entry.path)
      const hostPath = !browserFile && !entry.drive && hostPaths?.[index]
      const image = isAgentInlineImagePath(entry.path)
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
          const inlineLimit = result.reason === 'over-limit'
          outcomes[index] = refusedEntry(
            entry,
            result.reason,
            inlineLimit ? AGENT_SESSION_ATTACHMENT_MAX_BYTES : undefined
          )
        }
        continue
      }
      try {
        // Check the registered share, including when Explorer supplied a namespaced path.
        const localPath = (hostPath && wsl?.toWindows(hostPath)) || entry.path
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
          (stats.isDirectory || (!image && (await isWslDocument(localPath, stats.size, deadline))))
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
        if (
          owner.kind === 'runtime-session' &&
          stats.size > AGENT_SESSION_ATTACHMENT_UPLOAD_MAX_BYTES
        ) {
          outcomes[index] = refusedEntry(entry, 'over-limit')
          continue
        }
        outcomes[index] = { kind: 'readable', entry }
      } catch (err) {
        outcomes[index] = refusedEntry(entry, readRefusalKind(err))
      }
    }
  }
  await Promise.all(
    Array.from({ length: workerCount }, (_, index) =>
      runWorker(index === LOCAL_ATTACHMENT_INTAKE_CONCURRENCY - 1)
    )
  )
  // A transient owner change can stop all workers before the final owner check.
  return onDistro.length || local.length ? null : outcomes
}

function settleAttachmentOutcomes(
  args: LocalIntake,
  outcomes: readonly (LocalAttachmentEntryOutcome | undefined)[],
  has: (chipId: string) => boolean
) {
  const { owner, chips, draftScopeKey, claimedPaths } = args
  const readable: ReadableAttachment[] = []
  const eager: NativeChatReservedAttachment[] = []
  const refused: FileRefusal[] = []
  const failedNames: string[] = []
  for (const outcome of outcomes) {
    if (!outcome || (args.wsl && !has(outcome.entry.chipId))) {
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
  return { readable, eager, failedNames }
}

export async function attachNativeChatLocalAttachmentPaths(args: LocalIntake): Promise<void> {
  const {
    reserved,
    owner,
    draftScopeKey,
    chips,
    options,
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
  const reportUpload: NativeChatUploadNoticeHandler = (notice, source) => {
    if (source === 'host' && notice === uploadNotice) {
      return
    }
    uploadNotice = uploadNotice ? `${uploadNotice} ${notice}` : notice
    setNotice(uploadNotice)
  }
  const placement: NativeChatResolvedPathOptions = {
    ...options,
    destinationIsCurrent: ownerStillCurrent,
    preserveUploadNotice: () => uploadNotice !== null
  }
  const has = chips.has ?? hasNativeChatPendingAttachment
  const uploadIntake = args.wsl ? { ...args, options: placement } : args
  let uploading: Promise<void> | undefined
  // Run deferred batches in order to keep this drop within its upload slots.
  const enqueueUploads = (entries: NativeChatReservedAttachment[]) => {
    if (!entries.length) {
      return
    }
    const next = async () => {
      const paths = entries.some(({ drive }) => drive)
        ? await Promise.all(
            entries.map(async ({ chipId, path, drive }) => ({
              chipId,
              path: (await drive) ?? path
            }))
          )
        : entries
      const active = paths.filter(({ chipId }) => has(chipId))
      const abandoned = isAbandoned()
      if (abandoned || !ownerStillCurrent()) {
        active.forEach(({ chipId }) => chips.drop(chipId))
        if (!abandoned && active.length) {
          reportUpload(nativeChatAttachmentOwnerChangedNotice(), 'host')
        }
        return
      }
      await uploadFiles(uploadIntake, active, reportUpload)
      if (active.length && uploadNotice && !isAbandoned() && ownerStillCurrent()) {
        args.restoreUploadNotice?.(uploadNotice)
      }
    }
    uploading = uploading ? uploading.finally(next) : next()
  }
  let pending = reserved
  try {
    // Independent uploads must not wait for a stalled WSL check.
    if (botDraft || eagerUpload) {
      if (args.wsl && isAbandoned()) {
        return
      }
      if (args.wsl && !ownerStillCurrent()) {
        reportUpload(nativeChatAttachmentOwnerChangedNotice(), 'host')
        return
      }
      const files: NativeChatReservedAttachment[] = []
      const drives: NativeChatReservedAttachment[] = []
      pending = []
      for (const entry of reserved) {
        if (args.wsl && !has(entry.chipId)) {
          continue
        }
        if (botDraft && isAgentInlineImagePath(entry.path)) {
          pending.push(entry)
        } else if (entry.drive) {
          drives.push(entry)
        } else if (args.wsl?.fromWindows(entry.path)) {
          pending.push(entry)
        } else {
          files.push(entry)
        }
      }
      uploading = uploadFiles(uploadIntake, files, reportUpload)
      enqueueUploads(drives)
      // Observe early rejections during WSL checks. The original promise is awaited below.
      void uploading?.catch(() => {})
    }
    if (pending.length === 0) {
      return
    }
    const outcomes = await checkPendingAttachments(args, pending, eagerUpload)
    if (isAbandoned()) {
      return
    }
    if (!outcomes || !ownerStillCurrent()) {
      reportUpload(nativeChatAttachmentOwnerChangedNotice(), 'host')
      return
    }
    const { readable, eager, failedNames } = settleAttachmentOutcomes(args, outcomes, has)
    enqueueUploads(eager)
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
        ...placement,
        operation: {
          apply: (insertReferences) => {
            let attached = false
            const stagingScope =
              owner.kind === 'local'
                ? owner.stagingScope
                : owner.kind === 'runtime-session'
                  ? (draftScopeKey ?? structuredAgentSessionDraftScopeKey(owner.sessionId))
                  : undefined
            const completion = {
              focus: false,
              insertReferences,
              staged: Boolean(stagingScope)
            }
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
            // Another drop can clear a sibling failure while the WSL read is pending.
            if (attached && insertReferences && uploadNotice) {
              args.restoreUploadNotice?.(uploadNotice)
            } else if (!uploadNotice && failedNames.length) {
              queueMicrotask(() => setNotice(nativeChatAttachFailedNotice(failedNames)))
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
