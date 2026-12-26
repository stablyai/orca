import type { AttachmentInsertion } from '../../composer/editor/native-chat-composer-input'
import { hasNativeChatPendingAttachment } from '@/store/native-chat/attachments/native-chat-pending-attachment-scopes'
import { basename } from '@/lib/path'
import { extractIpcErrorMessage } from '@/runtime/errors/ipc-error'
import { describeDropSkipReason } from '@/lib/files/drop/drop-skip-reason-copy'
import { isAgentInlineImagePath } from '../../../../../../shared/native-chat/input/composer/agent-inline-image-types'
import type { NativeChatAttachmentFocusOptions } from '../uploads/native-chat-resolved-path-ownership'
import {
  nativeChatAttachFailedNotice,
  nativeChatAttachmentOwnerChangedNotice,
  nativeChatWorktreeNotReadyNotice
} from './native-chat-attachment-notices'
import {
  prepareNativeChatSessionAttachmentUpload,
  uploadNativeChatSessionAttachmentPaths
} from '@/store/native-chat/attachments/native-chat-session-attachment-upload'
import {
  resolveNativeChatAgentStagingTarget,
  type NativeChatAttachmentOwner,
  type NativeChatAttachmentStagingOwner,
  type NativeChatRuntimeSessionAttachmentOwner
} from '@/store/native-chat/attachments/native-chat-attachment-owner'
import { splitWslHostDropPaths } from '@/components/editor/file-drop/editor-file-drop-upload'
import { getWindowsPathAccess } from '@/lib/files/os-open/windows-path-access'
import { getConnectionId } from '@/lib/workspace/ownership/connection-context'
import { toRuntimeExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { stageClientFilesForAgent } from '@/runtime/files/imports/agent-file-staging'
import {
  recordRemoteUploadOutcome,
  remoteUploadRefusalCategory
} from '@/diagnostics/telemetry/remote-outcome-telemetry'
import type { RemoteUploadFailureCategory } from '../../../../../../shared/telemetry/schemas/telemetry-remote-outcomes-event-schemas'

export type NativeChatPendingAttachmentOptions = NativeChatAttachmentFocusOptions & {
  insertReferences?: ((paths: string[], placements?: AttachmentInsertion[]) => void) | null
}

export type NativeChatPendingAttachmentChips = {
  /** `serverOwned`: the file will live on the remote target, so a remote terminal may take it. */
  captureInsertion?: () => AttachmentInsertion | undefined
  begin: (
    previewUrl?: string,
    pendingName?: string,
    serverOwned?: boolean,
    gesture?: AttachmentInsertion
  ) => string | null
  resolve: (
    id: string,
    path: string,
    connectionId?: string | null,
    options?: NativeChatPendingAttachmentOptions
  ) => boolean
  has?: (id: string) => boolean
  /** Removes the chip; false when the user already removed it, so its file must not attach. */
  drop: (id: string) => boolean
  /** Persist @path references in the draft through IME composition and remounts. */
  attachReferences: (
    references: { id: string; path: string }[],
    options?: NativeChatPendingAttachmentOptions
  ) => boolean
}

export type NativeChatReservedAttachment = { path: string; chipId: string }

/** One named pending chip per file; a path without one was refused and the composer said why. */
export function reserveNativeChatAttachmentChips(
  chips: NativeChatPendingAttachmentChips,
  paths: string[],
  serverOwned = false,
  gesture?: AttachmentInsertion
): NativeChatReservedAttachment[] {
  return paths.flatMap((path) => {
    const chipId = chips.begin(undefined, basename(path), serverOwned, gesture)
    return chipId ? [{ path, chipId }] : []
  })
}

type NativeChatAttachmentUploadResult = {
  uploaded: { sourcePath: string; path: string; sourceIndex?: number }[]
  skipped: { sourcePath: string; reason: string; sourceIndex?: number }[]
  failed: { sourcePath: string; reason: string; sourceIndex?: number }[]
}

type PendingUploadOutcome =
  | { kind: 'uploaded'; path: string }
  | { kind: 'failed'; reason: string; cat?: RemoteUploadFailureCategory }

function pushQueuedOutcome(
  queues: Map<string, PendingUploadOutcome[]>,
  sourcePath: string,
  outcome: PendingUploadOutcome
): void {
  const existing = queues.get(sourcePath)
  if (existing) {
    existing.push(outcome)
  } else {
    queues.set(sourcePath, [outcome])
  }
}

/** Upload paired-server files behind pending chips; Send waits, and removed chips must never attach. */
export function attachNativeChatSessionAttachmentPaths(args: {
  pending: NativeChatReservedAttachment[]
  owner: NativeChatRuntimeSessionAttachmentOwner
  chips: NativeChatPendingAttachmentChips
  options?: NativeChatAttachmentFocusOptions
  isAbandoned: () => boolean
  ownerStillCurrent: () => boolean
  setNotice: (notice: string | null) => void
}): Promise<void> {
  const { owner, ...rest } = args
  let prepOk = false
  return attachNativeChatUploadedPaths({
    ...rest,
    onRemote: (o) =>
      recordRemoteUploadOutcome(
        false,
        o === 'catch' ? (prepOk ? 'transfer_failed' : 'prepare_failed') : o
      ),
    upload: async (paths) => {
      const prepared = await prepareNativeChatSessionAttachmentUpload(owner)
      return prepared.ok
        ? ((prepOk = true),
          { ok: true, ...(await uploadNativeChatSessionAttachmentPaths(paths, prepared.target)) })
        : prepared
    }
  })
}

/**
 * A WSL host's agent reads the files its distro holds, so those attach by Linux path, as a local chat
 * attaches a file in place. Returns the rest to upload: images, and files the distro does not hold.
 */
export async function attachWslDistroFiles(
  pending: NativeChatReservedAttachment[],
  owner: NativeChatAttachmentOwner,
  worktreeId: string | null,
  args: Omit<Parameters<typeof attachNativeChatUploadedPaths>[0], 'pending' | 'upload'>
): Promise<NativeChatReservedAttachment[]> {
  // Only a worktree on the host itself: an SSH target behind it is another machine.
  const access =
    owner.kind === 'runtime-session' && getConnectionId(worktreeId) === null
      ? getWindowsPathAccess(toRuntimeExecutionHostId(owner.environmentId))
      : null
  if (!access) {
    return pending
  }
  // Images still upload, as a local chat copies them into its store.
  const files = pending.flatMap(({ path }) => (isAgentInlineImagePath(path) ? [] : [path]))
  const hostPaths = new Map(
    [...splitWslHostDropPaths(files, access).inPlace].map(([hostPath, path]) => [path, hostPath])
  )
  await attachNativeChatUploadedPaths({
    ...args,
    pending: pending.filter(({ path }) => hostPaths.has(path)),
    // Nothing to copy: the host already holds each file.
    upload: async (paths) => ({
      ok: true,
      uploaded: paths.flatMap((sourcePath, sourceIndex) => {
        const path = hostPaths.get(sourcePath)
        return path ? [{ sourcePath, sourceIndex, path }] : []
      }),
      skipped: [],
      failed: []
    })
  })
  return pending.filter(({ path }) => !hostPaths.has(path))
}

/** Stage client files where a terminal-backed remote chat's agent runs, as a terminal drop does. */
export function attachNativeChatStagedAgentPaths(args: {
  pending: NativeChatReservedAttachment[]
  staging: NativeChatAttachmentStagingOwner
  chips: NativeChatPendingAttachmentChips
  options?: NativeChatAttachmentFocusOptions
  isAbandoned: () => boolean
  ownerStillCurrent: () => boolean
  setNotice: (notice: string | null) => void
}): Promise<void> {
  const { staging, ...rest } = args
  return attachNativeChatUploadedPaths({
    ...rest,
    upload: async (paths) => {
      const target = resolveNativeChatAgentStagingTarget(staging)
      if (!target) {
        return { ok: false, notice: nativeChatWorktreeNotReadyNotice() }
      }
      // Stop between files once the chat leaves this host, as a terminal drop does.
      const result = await stageClientFilesForAgent(target, paths, () => {
        if (!rest.ownerStillCurrent()) {
          throw new Error(nativeChatAttachmentOwnerChangedNotice())
        }
      })
      return {
        ok: true,
        uploaded: result.staged.map(({ sourcePath, hostPath }) => ({ sourcePath, path: hostPath })),
        skipped: result.skipped,
        failed: result.failed
      }
    }
  })
}

async function attachNativeChatUploadedPaths(args: {
  pending: NativeChatReservedAttachment[]
  upload: (
    paths: string[]
  ) => Promise<({ ok: true } & NativeChatAttachmentUploadResult) | { ok: false; notice: string }>
  chips: NativeChatPendingAttachmentChips
  options?: NativeChatAttachmentFocusOptions
  isAbandoned: () => boolean
  ownerStillCurrent: () => boolean
  setNotice: (notice: string | null) => void
  onRemote?: (o: 'ok' | 'catch' | RemoteUploadFailureCategory) => void
}): Promise<void> {
  const { pending } = args
  if (pending.length === 0) {
    return
  }
  const dropAll = (oldHost = false): void => {
    for (const { chipId } of pending) {
      if (args.chips.drop(chipId) && oldHost) {
        args.onRemote?.('old_host')
      }
    }
  }
  const outcomesByIndex = new Map<number, PendingUploadOutcome>()
  const fallbackByPath = new Map<string, PendingUploadOutcome[]>()
  const recordOutcome = (
    sourcePath: string,
    sourceIndex: number | undefined,
    outcome: PendingUploadOutcome
  ): void => {
    if (sourceIndex !== undefined && sourceIndex >= 0 && sourceIndex < pending.length) {
      outcomesByIndex.set(sourceIndex, outcome)
    } else {
      pushQueuedOutcome(fallbackByPath, sourcePath, outcome)
    }
  }
  try {
    const result = await args.upload(pending.map(({ path }) => path))
    if (!result.ok) {
      dropAll(Boolean(args.onRemote && !args.isAbandoned() && args.ownerStillCurrent()))
      args.setNotice(result.notice)
      return
    }
    for (const { sourcePath, path, sourceIndex } of result.uploaded) {
      recordOutcome(sourcePath, sourceIndex, { kind: 'uploaded', path })
    }
    for (const { sourcePath, reason, sourceIndex } of result.skipped) {
      recordOutcome(sourcePath, sourceIndex, {
        kind: 'failed',
        reason: describeDropSkipReason(reason) ?? reason,
        cat: remoteUploadRefusalCategory(reason)
      })
    }
    for (const { sourcePath, reason, sourceIndex } of result.failed) {
      recordOutcome(sourcePath, sourceIndex, { kind: 'failed', reason, cat: 'transfer_failed' })
    }
  } catch (error) {
    const cause = extractIpcErrorMessage(error, '')
    for (let index = 0; index < pending.length; index += 1) {
      outcomesByIndex.set(index, { kind: 'failed', reason: cause })
    }
  }
  if (args.isAbandoned()) {
    dropAll()
    return
  }
  if (!args.ownerStillCurrent()) {
    dropAll()
    args.setNotice(nativeChatAttachmentOwnerChangedNotice())
    return
  }
  const notAttached: { name: string; reason: string }[] = []
  const references: { id: string; path: string }[] = []
  for (const [index, { path, chipId }] of pending.entries()) {
    const outcome = outcomesByIndex.get(index) ?? fallbackByPath.get(path)?.shift()
    if (!outcome || outcome.kind !== 'uploaded') {
      if (args.chips.drop(chipId)) {
        args.onRemote?.(outcome?.cat ?? 'catch')
        notAttached.push({ name: basename(path), reason: outcome?.reason ?? '' })
      }
      continue
    }
    if (isAgentInlineImagePath(outcome.path)) {
      if (args.chips.resolve(chipId, outcome.path, null, args.options)) {
        args.onRemote?.('ok')
      }
      continue
    }
    references.push({ id: chipId, path: outcome.path })
  }
  // Insertions clear notices, so report failures afterward.
  const has = args.chips.has ?? hasNativeChatPendingAttachment
  const retained = args.onRemote && references.filter(({ id }) => has(id))
  if (references.length > 0 && args.chips.attachReferences(references, args.options)) {
    retained?.forEach(() => args.onRemote?.('ok'))
  }
  if (notAttached.length > 0) {
    const [first] = notAttached
    const shared = notAttached.every(({ reason }) => reason === first?.reason) ? first?.reason : ''
    args.setNotice(
      nativeChatAttachFailedNotice(
        notAttached.map(({ name }) => name),
        shared
      )
    )
  }
}
