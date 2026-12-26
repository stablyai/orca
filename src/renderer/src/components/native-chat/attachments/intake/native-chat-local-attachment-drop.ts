import {
  readBrowserAttachmentFile,
  releaseBrowserAttachmentFiles
} from '@/lib/files/drop/browser-attachment-files'
import { basename } from '@/lib/path'
import { userNamedFileAccess } from '@/lib/files/access/local-file-access'
import {
  CODEX_AUDIO_FILE,
  AGENT_SESSION_ATTACHMENT_MAX_BYTES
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

type LocalAttachmentEntryOutcome =
  | { kind: 'readable'; entry: NativeChatReservedAttachment }
  | {
      kind: 'refused'
      refusal: Exclude<IntakeRefusalInput, { kind: 'old-host' }>
      entry: NativeChatReservedAttachment
    }
  | { kind: 'failed'; name: string; entry: NativeChatReservedAttachment }

export async function attachNativeChatLocalAttachmentPaths(args: {
  reserved: NativeChatReservedAttachment[]
  owner: NativeChatAttachmentOwner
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
}): Promise<void> {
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
  // Remote bot item comments and bot groups stage images in the background and keep non-image docs on eager upload.
  if (
    owner.kind === 'runtime-session' &&
    (draftScopeKey?.startsWith(BOT_ITEM_COMMENT_DRAFT_SCOPE_PREFIX) ||
      draftScopeKey?.startsWith(BOT_GROUP_DRAFT_SCOPE_PREFIX))
  ) {
    const fileReserved = reserved.filter(({ path }) => !isAgentInlineImagePath(path))
    if (fileReserved.length > 0) {
      const imageReserved = reserved.filter(({ path }) => isAgentInlineImagePath(path))
      await Promise.all([
        imageReserved.length > 0
          ? attachNativeChatLocalAttachmentPaths({ ...args, reserved: imageReserved })
          : undefined,
        attachNativeChatSessionAttachmentPaths({
          pending: fileReserved,
          owner,
          chips,
          options,
          isAbandoned,
          ownerStillCurrent,
          setNotice
        })
      ])
      return
    }
  }
  const pending = [...reserved]
  try {
    if (pending.length === 0) {
      return
    }
    const readable: typeof pending = []
    const refused: Exclude<IntakeRefusalInput, { kind: 'old-host' }>[] = []
    const failedNames: string[] = []
    let imageDeadline: number | undefined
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
        const localImage =
          !browserFile &&
          owner.kind === 'local' &&
          Boolean(owner.structuredSessionId) &&
          isAgentInlineImagePath(entry.path)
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
            outcomes[index] = {
              kind: 'refused',
              refusal: { kind: result.reason, name: basename(entry.path) },
              entry
            }
          }
          continue
        }
        try {
          const stats = browserFile
            ? { size: browserFile.size, isDirectory: false, mode: undefined }
            : await window.api.fs.stat({ filePath: entry.path, access: userNamedFileAccess() })
          if (stats.mode !== undefined && !stats.isDirectory && (stats.mode & 0o444) === 0) {
            outcomes[index] = {
              kind: 'refused',
              refusal: { kind: 'permission-denied', name: basename(entry.path) },
              entry
            }
            continue
          }
          if (owner.kind === 'runtime-session' && stats.size > AGENT_SESSION_ATTACHMENT_MAX_BYTES) {
            outcomes[index] = {
              kind: 'refused',
              refusal: { kind: 'over-limit', name: basename(entry.path) },
              entry
            }
            continue
          }
          outcomes[index] = { kind: 'readable', entry }
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err ?? '')
          const kind = /\bENOENT\b|no such file/i.test(msg) ? 'missing' : 'permission-denied'
          outcomes[index] = {
            kind: 'refused',
            refusal: { kind, name: basename(entry.path) },
            entry
          }
        }
      }
    }
    await Promise.all(Array.from({ length: workerCount }, () => runWorker()))
    if (isAbandoned()) {
      return
    }
    if (!ownerStillCurrent()) {
      setNotice(nativeChatAttachmentOwnerChangedNotice())
      return
    }
    for (const outcome of outcomes) {
      if (!outcome) {
        continue
      }
      if (outcome.kind === 'readable') {
        readable.push(outcome.entry)
      } else if (outcome.kind === 'refused') {
        refused.push(outcome.refusal)
        if (chips.drop(outcome.entry.chipId) && owner.kind === 'runtime-session') {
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
    if (readable.length === 0) {
      if (failedNames.length > 0) {
        setNotice(nativeChatAttachFailedNotice(failedNames))
      }
      return
    }
    const prepared = pending.splice(0)
    const retainedPaths = new Set<string>()
    readable.forEach(({ path }) => claimedPaths.add(path))
    attachResolvedPaths(
      readable.map(({ path }) => path),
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
            for (const { path, chipId } of readable) {
              const scopeKey =
                stagingScope ??
                (owner.kind === 'local' && owner.structuredSessionId && CODEX_AUDIO_FILE.test(path)
                  ? draftScopeKey
                  : undefined)
              const scope = scopeKey ? nativeChatPendingAttachmentScope(scopeKey, chipId) : null
              const retained = isAgentInlineImagePath(path)
                ? chips.resolve(chipId, path, undefined, completion)
                : chips.attachReferences([{ id: chipId, path }], completion)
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
            if (failedNames.length > 0) {
              queueMicrotask(() => setNotice(nativeChatAttachFailedNotice(failedNames)))
            }
            return attached
          },
          cancel: () => {
            prepared.forEach(({ chipId }) => chips.drop(chipId))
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
  }
}
