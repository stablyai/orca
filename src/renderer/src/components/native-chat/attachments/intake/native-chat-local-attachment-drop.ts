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
import type { NativeChatAttachmentOwner } from '../uploads/native-chat-attachment-owner'
import {
  stageNativeChatDraftFile,
  startNativeChatStagedUploads
} from '../../drafts/native-chat-draft-attachment-staging'
import {
  BOT_GROUP_DRAFT_SCOPE_PREFIX,
  BOT_ITEM_COMMENT_DRAFT_SCOPE_PREFIX,
  structuredAgentSessionDraftScopeKey
} from '../../drafts/native-chat-draft-scope'
import { DRAG_TEMP_COPY_TIMEOUT_MS } from '../../../../../../shared/file-import/native-file-drop-preparation'
import { isAgentInlineImagePath } from '../../../../../../shared/native-chat/input/composer/agent-inline-image-types'
import { nativeChatPendingAttachmentScope } from '../chips/native-chat-pending-attachment-scopes'
import type {
  NativeChatAttachmentFocusOptions,
  NativeChatResolvedPathOptions
} from '../uploads/native-chat-resolved-path-ownership'
import {
  attachNativeChatSessionAttachmentPaths,
  type NativeChatPendingAttachmentChips,
  type NativeChatReservedAttachment
} from './native-chat-session-attachment-drop'

export async function attachNativeChatLocalAttachmentPaths(args: {
  reserved: NativeChatReservedAttachment[]
  owner: NativeChatAttachmentOwner
  draftScopeKey?: string
  chips: NativeChatPendingAttachmentChips
  options?: NativeChatAttachmentFocusOptions
  claimedPaths: Set<string>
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
    for (const entry of pending) {
      if (isAbandoned()) {
        return
      }
      if (!ownerStillCurrent()) {
        setNotice(nativeChatAttachmentOwnerChangedNotice())
        return
      }
      try {
        const browserFile = readBrowserAttachmentFile(entry.path)
        const stats = browserFile
          ? { size: browserFile.size, isDirectory: false, mode: undefined }
          : await window.api.fs.stat({ filePath: entry.path, access: userNamedFileAccess() })
        if (stats.mode !== undefined && !stats.isDirectory && (stats.mode & 0o444) === 0) {
          refused.push({ kind: 'permission-denied', name: basename(entry.path) })
          chips.drop(entry.chipId)
          continue
        }
        const localImage =
          !browserFile &&
          owner.kind === 'local' &&
          owner.structuredSessionId &&
          isAgentInlineImagePath(entry.path)
        if (
          (localImage || owner.kind === 'runtime-session') &&
          stats.size > AGENT_SESSION_ATTACHMENT_MAX_BYTES
        ) {
          refused.push({ kind: 'over-limit', name: basename(entry.path) })
          chips.drop(entry.chipId)
          releaseBrowserAttachmentFiles([entry.path])
          continue
        }
        if (localImage) {
          imageDeadline ??= performance.now() + DRAG_TEMP_COPY_TIMEOUT_MS
          const remainingMs = Math.ceil(imageDeadline - performance.now())
          const path =
            remainingMs > 0
              ? await window.api.fs.storeLocalChatImage(entry.path, remainingMs).catch(() => null)
              : null
          if (!path) {
            failedNames.push(basename(entry.path))
            chips.drop(entry.chipId)
            continue
          }
          readable.push({ ...entry, path })
        } else {
          readable.push(entry)
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err ?? '')
        const kind = /\bENOENT\b|no such file/i.test(msg) ? 'missing' : 'permission-denied'
        refused.push({ kind, name: basename(entry.path) })
        chips.drop(entry.chipId)
        releaseBrowserAttachmentFiles([entry.path])
      }
    }
    if (isAbandoned()) {
      return
    }
    if (!ownerStillCurrent()) {
      setNotice(nativeChatAttachmentOwnerChangedNotice())
      return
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
