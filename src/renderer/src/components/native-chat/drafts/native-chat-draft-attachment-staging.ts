import { nativeChatTextAttachmentParts } from '../../../../../shared/native-chat/attachments/native-chat-text-attachment-references'
import type { NativeChatRuntimeSessionAttachmentOwner } from '../attachments/uploads/native-chat-attachment-owner'
import type { NativeChatComposerDraft } from './native-chat-composer-draft-storage'
import { releaseBrowserAttachmentFiles } from '@/lib/files/drop/browser-attachment-files'
import {
  getNativeChatStagedUploadState,
  prepareStagedInputUploads,
  runStagedUploadsForOwner,
  setNativeChatStagedUploadRetryHandler,
  setNativeChatStagedUploadState,
  type StagedUploadPrepareControls
} from './native-chat-staged-uploads'
import {
  abortStagedUploadRequests,
  adjustTrackedPath,
  hasTrackedStagedPath,
  resolveRestoredRemoteClientFiles,
  restoredDraftPaths
} from './native-chat-staged-upload-queue'

export { noteRestoredNativeChatDraft } from './native-chat-staged-upload-queue'
export const hasRestoredNativeChatDraftPaths = (scope: string): boolean =>
  (restoredDraftPaths.get(scope)?.size ?? 0) > 0

export type NativeChatStagedInput = {
  text: string
  attachments?: readonly { path: string; connectionId?: string | null }[]
}

type StagedFiles = {
  scope: string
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

const currentFiles = (f: StagedFiles): StagedFiles => (f.movedTo ? currentFiles(f.movedTo) : f)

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

export const getNativeChatStagedFilePaths = (s: string): string[] => [
  ...(staged.get(s)?.paths ?? [])
]

/** Drop local staging tracking without unlinking temp files when ownership transfers to another window. */
export const detachNativeChatStagedFiles = (scope: string): void => {
  staged.delete(scope)
}

export const hasNativeChatStagedFiles = (s: string): boolean => (staged.get(s)?.paths.size ?? 0) > 0

export function stageNativeChatDraftFile(scope: string, path: string, inDraft = true): void {
  let files = staged.get(scope)
  if (!files) {
    files = {
      scope,
      paths: new Set(),
      draftPaths: new Set(),
      heldInputs: new Set(),
      leases: new Set(),
      textReferences: new Set(),
      uploads: new Map(),
      activeRequests: new Map()
    }
    staged.set(scope, files)
  }
  adjustTrackedPath(files.paths, path, true)
  if (inDraft) {
    files.draftPaths.add(path)
  }
}

export function moveNativeChatStagedFiles(from: string, to: string): void {
  if (from === to) {
    return
  }
  const restored = restoredDraftPaths.get(from)
  if (restored) {
    restoredDraftPaths.set(to, new Set([...(restoredDraftPaths.get(to) ?? []), ...restored]))
    restoredDraftPaths.delete(from)
  }
  const files = staged.get(from)
  if (!files) {
    return
  }
  const existing = staged.get(to)
  if (existing) {
    existing.paths.forEach((path) => {
      adjustTrackedPath(existing.paths, path, false)
      adjustTrackedPath(files.paths, path, true)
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
  files.scope = to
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
  abortStagedUploadRequests(files.activeRequests, paths)
  for (const path of paths) {
    adjustTrackedPath(files.paths, path, false)
    files.draftPaths.delete(path)
    files.textReferences.delete(path)
    files.uploads.forEach((uploads) => uploads.delete(path))
    if (!hasTrackedStagedPath(path) && getNativeChatStagedUploadState(path)) {
      setNativeChatStagedUploadState(path, undefined)
    }
  }
  if (!files.paths.size) {
    staged.forEach((held, key) => {
      if (held === files) {
        staged.delete(key)
      }
    })
  }
}

export function releaseNativeChatStagedFiles(scope: string): void {
  restoredDraftPaths.delete(scope)
  const files = staged.get(scope)
  if (files) {
    releaseFiles(files, [...files.paths])
  }
}

export function startNativeChatStagedUploads(
  scope: string,
  owner: NativeChatRuntimeSessionAttachmentOwner,
  paths: readonly string[]
): Promise<void> {
  const files = paths.length ? staged.get(scope) : undefined
  return files
    ? runStagedUploadsForOwner(() => currentFiles(files), owner, paths)
    : Promise.resolve()
}

setNativeChatStagedUploadRetryHandler((s, o, p) => void startNativeChatStagedUploads(s, o, [p]))

/** Keep the submitted files across draft moves, and retain successful uploads after a partial failure. */
export function captureNativeChatStagedInput(scope: string, input?: NativeChatStagedInput) {
  let files = staged.get(scope)
  let released = false
  const paths = files ? (input ? inputPaths(files, input) : [...files.paths]) : []
  const matching = [...(files?.heldInputs ?? [])].filter(
    (held) => paths.length === held.size && paths.every((path) => held.has(path))
  )
  // Two held messages naming the same files each take their own set; a retry re-adopts its leased one.
  const lease = matching.find((held) => !files?.leases.has(held)) ?? matching[0] ?? new Set(paths)
  files?.leases.add(lease)
  return {
    release: (input?: NativeChatStagedInput): void => {
      released = true
      if (files) {
        const owner = currentFiles(files)
        const released = input ? inputPaths(owner, input) : [...lease]
        released.forEach((path) => lease.delete(path))
        if (!lease.size) {
          owner.leases.delete(lease)
          owner.heldInputs.delete(lease)
        }
        pruneFiles(owner)
      }
    },
    prepare: async <T extends NativeChatStagedInput>(
      input: T,
      session: { sessionId: string; runtimeEnvironmentId: string | null; worktreeId?: string },
      controls?: StagedUploadPrepareControls
    ): Promise<T> => {
      if (!session.runtimeEnvironmentId) {
        return input
      }
      const combined = new Set(files ? inputPaths(currentFiles(files), input) : [])
      const existing = await resolveRestoredRemoteClientFiles(
        files ? currentFiles(files).scope : scope,
        input,
        combined,
        session.worktreeId
      )
      if (released || controls?.signal?.aborted) {
        throw new Error('Upload cancelled.')
      }
      if (existing.length) {
        const targetScope = files ? currentFiles(files).scope : scope
        existing.forEach((p) => {
          stageNativeChatDraftFile(targetScope, p, false)
          lease.add(p)
          combined.add(p)
        })
        files = files ? currentFiles(files) : staged.get(targetScope)
        files?.leases.add(lease)
      }
      if (!files || !combined.size) {
        return input
      }
      const captured = files
      const canAbortPath = (path: string): boolean => {
        const owner = currentFiles(captured)
        return (
          !owner.draftPaths.has(path) &&
          ![...owner.heldInputs, ...owner.leases].some((set) => set !== lease && set.has(path))
        )
      }
      return prepareStagedInputUploads(
        () => currentFiles(captured),
        input,
        [...combined],
        { sessionId: session.sessionId, runtimeEnvironmentId: session.runtimeEnvironmentId },
        controls,
        canAbortPath
      )
    }
  }
}
