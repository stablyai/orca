import { nativeChatTextAttachmentParts } from '../../../../../shared/native-chat/attachments/native-chat-text-attachment-references'
import type { NativeChatRuntimeSessionAttachmentOwner } from '../attachments/uploads/native-chat-attachment-owner'
import type { NativeChatComposerDraft } from './native-chat-composer-draft-storage'
import { releaseBrowserAttachmentFiles } from '@/lib/files/drop/browser-attachment-files'
import {
  getNativeChatStagedUploadState,
  prepareStagedInputUploads,
  runStagedUploadsForOwner,
  setNativeChatStagedUploadRetryHandler,
  setNativeChatStagedUploadState
} from './native-chat-staged-uploads'
import {
  abortQueuedStagedUpload,
  clearRestoredNativeChatDraftPaths,
  hasTrackedStagedPath,
  moveRestoredNativeChatDraftPaths,
  resolveRestoredRemoteClientFiles,
  trackStagedPathAdded,
  trackStagedPathDeleted
} from './native-chat-staged-upload-queue'

export {
  hasRestoredNativeChatDraftPaths,
  noteRestoredNativeChatDraft
} from './native-chat-staged-upload-queue'

export type NativeChatStagedInput = {
  text: string
  attachments?: readonly { path: string; connectionId?: string | null }[]
}

type StagedFiles = {
  paths: Set<string>
  draftPaths: Set<string>
  heldInputs: Set<Set<string>>
  leases: Set<Set<string>>
  draft?: NativeChatComposerDraft
  referenceText?: string
  textReferences: Set<string>
  movedTo?: StagedFiles
  uploads: Map<string, Map<string, Promise<string>>>
  activeRequests: Map<string, Set<string>>
}
const staged = new Map<string, StagedFiles>()

const currentFiles = (files: StagedFiles): StagedFiles =>
  files.movedTo ? currentFiles(files.movedTo) : files

function inputPaths(files: StagedFiles, input: NativeChatStagedInput): string[] {
  const referenced = new Set(
    nativeChatTextAttachmentParts(input.text, true, (path) => files.paths.has(path)).flatMap(
      (part) => (part.path ? [part.path] : [])
    )
  )
  return [...files.paths].filter(
    (path) => input.attachments?.some((image) => image.path === path) || referenced.has(path)
  )
}

export const isNativeChatStagedUploadPath = (path: string): boolean =>
  getNativeChatStagedUploadState(path) !== undefined || hasTrackedStagedPath(path)

export const hasNativeChatStagedFiles = (scope: string): boolean =>
  (staged.get(scope)?.paths.size ?? 0) > 0

function ensureStagedFiles(scope: string): StagedFiles {
  const existing = staged.get(scope)
  if (existing) {
    return existing
  }
  const files: StagedFiles = {
    paths: new Set(),
    draftPaths: new Set(),
    heldInputs: new Set(),
    leases: new Set(),
    textReferences: new Set(),
    uploads: new Map(),
    activeRequests: new Map()
  }
  staged.set(scope, files)
  return files
}

export function stageNativeChatDraftFile(scope: string, path: string): void {
  const files = ensureStagedFiles(scope)
  trackStagedPathAdded(files.paths, path)
  files.draftPaths.add(path)
}

export function moveNativeChatStagedFiles(from: string, to: string): void {
  if (from === to) {
    return
  }
  moveRestoredNativeChatDraftPaths(from, to)
  const files = staged.get(from)
  if (!files) {
    return
  }
  const existing = staged.get(to)
  if (existing) {
    existing.paths.forEach((path) => {
      trackStagedPathDeleted(existing.paths, path)
      trackStagedPathAdded(files.paths, path)
    })
    existing.draftPaths.forEach((path) => files.draftPaths.add(path))
    existing.leases.forEach((lease) => files.leases.add(lease))
    existing.heldInputs.forEach((held) => files.heldInputs.add(held))
    for (const [target, uploads] of existing.uploads) {
      const held = files.uploads.get(target) ?? new Map<string, Promise<string>>()
      uploads.forEach((upload, path) => held.set(path, held.get(path) ?? upload))
      files.uploads.set(target, held)
    }
    for (const [path, requests] of existing.activeRequests) {
      const held = files.activeRequests.get(path) ?? new Set<string>()
      requests.forEach((id) => held.add(id))
      files.activeRequests.set(path, held)
    }
    existing.movedTo = files
  }
  files.paths.forEach((path) => {
    const state = getNativeChatStagedUploadState(path)
    if (state?.status === 'failed' && state.scope === from) {
      setNativeChatStagedUploadState(path, { ...state, scope: to })
    }
  })
  staged.set(to, files)
  staged.delete(from)
  files.draft = undefined
}

function pruneFiles(files: StagedFiles): void {
  const retained = new Set([
    ...files.draftPaths,
    ...[...files.heldInputs].flatMap((held) => [...held]),
    ...[...files.leases].flatMap((lease) => [...lease])
  ])
  releaseFiles(
    files,
    [...files.paths].filter((path) => !retained.has(path))
  )
}

/** Draft edits release removed files; accepted sends keep their own leases until settlement. */
export function reconcileNativeChatStagedDraft(
  scope: string,
  draft?: NativeChatComposerDraft
): void {
  const files = staged.get(scope)
  if (!files || files.draft === draft) {
    return
  }
  const previous = files.draft
  files.draft = draft
  if (
    previous &&
    draft &&
    previous.text === draft.text &&
    previous.images === draft.images &&
    previous.pastedTextFiles === draft.pastedTextFiles
  ) {
    return
  }
  if (files.referenceText !== draft?.text) {
    files.referenceText = draft?.text
    files.textReferences = new Set(
      nativeChatTextAttachmentParts(draft?.text ?? '', true, () => true).flatMap((part) =>
        part.path ? [part.path] : []
      )
    )
  }
  const images = new Set(draft?.images.map(({ path }) => path))
  const pasted = new Set(Object.values(draft?.pastedTextFiles ?? {}))
  files.draftPaths = new Set(
    [...files.paths].filter(
      (path) => images.has(path) || pasted.has(path) || files.textReferences.has(path)
    )
  )
  pruneFiles(files)
}

/** `keepEarlier` adds a held message behind the ones already held, instead of replacing them. */
export function holdNativeChatStagedInput(
  scope: string,
  input: NativeChatStagedInput,
  options: { keepEarlier?: true } = {}
): void {
  const files = staged.get(scope)
  if (files) {
    if (!options.keepEarlier) {
      files.heldInputs.clear()
    }
    files.heldInputs.add(new Set(inputPaths(files, input)))
    pruneFiles(files)
  }
}

function releaseFiles(files: StagedFiles, paths: string[]): void {
  if (!paths.length) {
    return
  }
  releaseBrowserAttachmentFiles(paths)
  const abortIds: string[] = []
  for (const path of paths) {
    trackStagedPathDeleted(files.paths, path)
    files.draftPaths.delete(path)
    files.textReferences.delete(path)
    files.uploads.forEach((uploads) => uploads.delete(path))
    files.activeRequests.get(path)?.forEach((id) => {
      if (!abortQueuedStagedUpload(id)) {
        abortIds.push(id)
      }
    })
    files.activeRequests.delete(path)
    if (getNativeChatStagedUploadState(path)) {
      setNativeChatStagedUploadState(path, undefined)
    }
  }
  if (abortIds.length) {
    void import('../attachments/uploads/native-chat-session-attachment-upload').then(
      ({ abortNativeChatSessionAttachmentUpload }) =>
        abortIds.forEach((id) => abortNativeChatSessionAttachmentUpload(id))
    )
  }
  if (!files.paths.size) {
    staged.forEach((held, scope) => {
      if (held === files) {
        staged.delete(scope)
      }
    })
  }
}

export const releaseNativeChatStagedFiles = (scope: string): void => {
  clearRestoredNativeChatDraftPaths(scope)
  const files = staged.get(scope)
  if (files) {
    releaseFiles(files, [...files.paths])
  }
}

/** Begin uploading staged client files immediately on attach; Send joins the same promises. */
export const startNativeChatStagedUploads = async (
  scope: string,
  owner: NativeChatRuntimeSessionAttachmentOwner,
  paths: readonly string[]
): Promise<void> => {
  const files = paths.length ? staged.get(scope) : undefined
  if (files) {
    await runStagedUploadsForOwner(() => currentFiles(files), scope, owner, paths)
  }
}

setNativeChatStagedUploadRetryHandler((scope, owner, path) => {
  void startNativeChatStagedUploads(scope, owner, [path])
})

/** Keep the submitted files across draft moves, and retain successful uploads after a partial failure. */
export function captureNativeChatStagedInput(scope: string, input?: NativeChatStagedInput) {
  let files = staged.get(scope)
  const paths = files ? (input ? inputPaths(files, input) : [...files.paths]) : []
  const matching = [...(files?.heldInputs ?? [])].filter(
    (held) => paths.length === held.size && paths.every((path) => held.has(path))
  )
  // Two held messages naming the same files each take their own set; a retry re-adopts its leased one.
  const lease = matching.find((held) => !files?.leases.has(held)) ?? matching[0] ?? new Set(paths)
  files?.leases.add(lease)
  return {
    release: (input?: NativeChatStagedInput): void => {
      if (files) {
        const owner = currentFiles(files)
        ;(input ? inputPaths(owner, input) : [...lease]).forEach((path) => lease.delete(path))
        if (!lease.size) {
          owner.leases.delete(lease)
          owner.heldInputs.delete(lease)
        }
        pruneFiles(owner)
      }
    },
    prepare: async <T extends NativeChatStagedInput>(
      input: T,
      session: { sessionId: string; runtimeEnvironmentId: string | null; worktreeId?: string }
    ): Promise<T> => {
      if (!session.runtimeEnvironmentId) {
        return input
      }
      const combined = new Set(files ? inputPaths(currentFiles(files), input) : [])
      const existing = await resolveRestoredRemoteClientFiles(
        scope,
        input,
        combined,
        session.worktreeId
      )
      if (existing.length) {
        files = ensureStagedFiles(scope)
        files.leases.add(lease)
        existing.forEach((p) => {
          trackStagedPathAdded(files!.paths, p)
          lease.add(p)
          combined.add(p)
        })
      }
      if (!files || !combined.size) {
        return input
      }
      const captured = files
      return prepareStagedInputUploads(() => currentFiles(captured), scope, input, [...combined], {
        sessionId: session.sessionId,
        runtimeEnvironmentId: session.runtimeEnvironmentId
      })
    }
  }
}
