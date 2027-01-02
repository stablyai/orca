import { nativeChatTextAttachmentParts } from '../../../../../shared/native-chat/attachments/native-chat-text-attachment-references'
import type { NativeChatRuntimeSessionAttachmentOwner } from '@/store/native-chat/attachments/native-chat-attachment-owner'
import type { NativeChatComposerDraft } from './native-chat-composer-draft-storage'
import {
  isBrowserAttachmentFileToken,
  releaseBrowserAttachmentFiles
} from '@/lib/files/drop/browser-attachment-files'
import * as stagedUploads from './native-chat-staged-uploads'
import * as queue from './native-chat-staged-upload-queue'
import { rewriteUploadedStagedInput } from './native-chat-staged-upload-failure'

export {
  addRestoredNativeChatDraftImages,
  hasRestoredNativeChatDraftPaths,
  isNativeChatStagedFileInScope,
  noteRestoredNativeChatDraft,
  noteRestoredNativeChatHeldImages,
  useIsNativeChatStagedFileInScope,
  useNativeChatStagedScopePaths
} from './native-chat-staged-upload-queue'

export type NativeChatStagedInput = {
  text: string
  attachments?: readonly { path: string; connectionId?: string | null }[]
}

const UNRECONCILED = Symbol('unreconciled')

type StagedFiles = {
  scope: string
  paths: Set<string>
  draftPaths: Set<string>
  /** Files a draft edit removed, for the editor's undo to bring back. */
  removedPaths: Set<string>
  heldInputs: Set<Set<string>>
  leases: Set<Set<string>>
  draft: NativeChatComposerDraft | typeof UNRECONCILED | undefined
  referenceText?: string
  textReferences: Set<string>
  movedTo?: StagedFiles
  uploads: Map<string, Map<string, Promise<string>>>
  activeRequests: Map<string, Set<string>>
}
const staged = new Map<string, StagedFiles>()

export type NativeChatStagedVimRegister = Pick<
  NativeChatComposerDraft,
  'text' | 'pastedTextFiles'
> & {
  id: object
}

// Put can recover these paths even after an ordinary draft edit forgets them.
const registerSources = new WeakMap<object, { owner: StagedFiles; paths: Set<string> }>()

const currentFiles = (f: StagedFiles): StagedFiles => (f.movedTo ? currentFiles(f.movedTo) : f)

export const isNativeChatStagedUploadPath = (path: string): boolean =>
  stagedUploads.getNativeChatStagedUploadState(path) !== undefined ||
  queue.hasTrackedStagedPath(path)

export const getNativeChatStagedFilePaths = (s: string): string[] => [
  ...(staged.get(s)?.paths ?? [])
]

/** Drop local staging tracking without unlinking temp files when ownership transfers to another window. */
export const detachNativeChatStagedFiles = (scope: string): void => {
  const files = staged.get(scope)
  if (files) {
    files.paths.forEach((path) => queue.adjustTrackedPath(files.paths, path, false))
    staged.delete(scope)
    queue.syncStagedScopePaths(scope)
  }
}

export const hasNativeChatStagedFiles = (s: string): boolean => (staged.get(s)?.paths.size ?? 0) > 0

export function stageNativeChatDraftFile(scope: string, path: string, inDraft = true): void {
  let files = staged.get(scope)
  if (!files) {
    files = {
      scope,
      paths: new Set(),
      draftPaths: new Set(),
      removedPaths: new Set(),
      heldInputs: new Set(),
      leases: new Set(),
      draft: UNRECONCILED,
      textReferences: new Set(),
      uploads: new Map(),
      activeRequests: new Map()
    }
    staged.set(scope, files)
  }
  const added = !files.paths.has(path)
  queue.adjustTrackedPath(files.paths, path, true)
  if (inDraft) {
    files.draft = UNRECONCILED
    files.draftPaths.add(path)
  }
  void (added && queue.syncStagedScopePaths(scope, files.paths))
}

export function moveNativeChatStagedFiles(from: string, to: string): void {
  if (from === to) {
    return
  }
  queue.moveRestoredNativeChatPaths(from, to)
  const files = staged.get(from)
  if (!files) {
    return
  }
  const existing = staged.get(to)
  if (existing) {
    existing.paths.forEach((path) => {
      queue.adjustTrackedPath(existing.paths, path, false)
      queue.adjustTrackedPath(files.paths, path, true)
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
    const state = stagedUploads.getNativeChatStagedUploadState(path)
    if (state?.status === 'failed' && state.scope === from) {
      stagedUploads.setNativeChatStagedUploadState(path, { ...state, scope: to })
    }
  })
  files.scope = to
  staged.set(to, files)
  staged.delete(from)
  files.draft = UNRECONCILED
  queue.syncStagedScopePaths(from)
  queue.syncStagedScopePaths(to, files.paths)
}

function pruneFiles(files: StagedFiles): void {
  const retained = new Set([
    ...files.draftPaths,
    ...[...files.heldInputs].flatMap((held) => [...held]),
    ...[...files.leases].flatMap((lease) => [...lease])
  ])
  const released = [...files.paths].filter((path) => !retained.has(path))
  releaseFiles(files, released)
}

/** The IME candidate is written alone before its returned messages rejoin it in the same edit. */
export function keepNativeChatStagedDraftForEdit(scope: string): (() => void) | undefined {
  const files = staged.get(scope)
  if (!files?.draftPaths.size) {
    return
  }
  const paths = files.draftPaths
  files.leases.add(paths)
  return () => {
    const owner = currentFiles(files)
    if (owner.leases.delete(paths) && owner.draftPaths !== paths) {
      pruneFiles(owner)
    }
  }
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
    previous !== UNRECONCILED &&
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
  const previousDraftPaths = files.draftPaths
  files.draftPaths = new Set(
    [...files.paths].filter(
      (path) => images.has(path) || pasted.has(path) || files.textReferences.has(path)
    )
  )
  // The same path written again can name the host's own file.
  files.textReferences.forEach((path) => files.removedPaths.delete(path))
  // Record the draft removal even when a send lease still holds the file.
  for (const path of previousDraftPaths) {
    if (!files.draftPaths.has(path) && !isBrowserAttachmentFileToken(path)) {
      files.removedPaths.add(path)
    }
  }
  pruneFiles(files)
}

/** Track files whose references the editor's undo or redo brought back. */
export function restoreUndoneNativeChatStagedFiles(
  scope: string,
  draft: Pick<NativeChatComposerDraft, 'text' | 'pastedTextFiles'>,
  putRegister?: object
): void {
  const removed = staged.get(scope)?.removedPaths
  const source = putRegister && registerSources.get(putRegister)
  const retained = source && currentFiles(source.owner).scope === scope ? source.paths : undefined
  if (!removed?.size && !retained?.size) {
    return
  }
  const pasted = Object.values(draft.pastedTextFiles ?? {})
  const references = nativeChatTextAttachmentParts(draft.text, true, (path) =>
    Boolean(removed?.has(path) || retained?.has(path))
  ).map(({ path }) => path)
  for (const path of [...pasted, ...references]) {
    if (path && (removed?.delete(path) || retained?.has(path))) {
      stageNativeChatDraftFile(scope, path)
    }
  }
}

export function forgetRemovedNativeChatStagedFiles(
  scope: string,
  registers: readonly NativeChatStagedVimRegister[]
): void {
  const files = staged.get(scope)
  if (!files?.removedPaths.size) {
    return
  }
  const removed = files.removedPaths
  const keep = new Set<string>()
  for (const { id, text, pastedTextFiles } of registers) {
    const paths = [
      ...Object.values(pastedTextFiles ?? {}),
      ...nativeChatTextAttachmentParts(text, true, (path) => removed.has(path)).map(
        ({ path }) => path
      )
    ].filter((path): path is string => path !== undefined && removed.has(path))
    if (paths.length > 0) {
      const previous = registerSources.get(id)
      registerSources.set(id, {
        owner: files,
        paths: new Set([...(previous?.paths ?? []), ...paths])
      })
      paths.forEach((path) => keep.add(path))
    }
  }
  for (const path of removed) {
    if (!keep.has(path)) {
      removed.delete(path)
    }
  }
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
    files.heldInputs.add(new Set(queue.stagedInputPaths(files.paths, input)))
    pruneFiles(files)
  }
}

function releaseFiles(files: StagedFiles, paths: string[]): void {
  if (!paths.length) {
    return
  }
  releaseBrowserAttachmentFiles(paths)
  queue.abortStagedUploadRequests(files.activeRequests, paths)
  for (const path of paths) {
    queue.adjustTrackedPath(files.paths, path, false)
    files.draftPaths.delete(path)
    files.textReferences.delete(path)
    files.uploads.forEach((uploads) => uploads.delete(path))
    if (!queue.hasTrackedStagedPath(path) && stagedUploads.getNativeChatStagedUploadState(path)) {
      stagedUploads.setNativeChatStagedUploadState(path, undefined)
    }
  }
  if (!files.paths.size && !files.removedPaths.size) {
    staged.forEach((held, key) => {
      if (held === files) {
        staged.delete(key)
      }
    })
  }
  queue.syncStagedScopePaths(files.scope, files.paths)
}

export function releaseNativeChatStagedFiles(scope: string): void {
  queue.clearRestoredNativeChatPaths(scope)
  const files = staged.get(scope)
  if (files) {
    files.removedPaths.clear()
    releaseFiles(files, [...files.paths])
    staged.delete(scope)
  }
}

export function startNativeChatStagedUploads(
  scope: string,
  owner: NativeChatRuntimeSessionAttachmentOwner,
  paths: readonly string[]
): Promise<void> {
  const files = paths.length ? staged.get(scope) : undefined
  return files
    ? stagedUploads.runStagedUploadsForOwner(() => currentFiles(files), owner, paths)
    : Promise.resolve()
}

stagedUploads.setNativeChatStagedUploadRetryHandler(
  (s, o, p) => void startNativeChatStagedUploads(s, o, [p])
)

/** Keep the submitted files across draft moves, and retain successful uploads after a partial failure. */
export function captureNativeChatStagedInput(scope: string, input?: NativeChatStagedInput) {
  let files = staged.get(scope)
  let released = false
  const paths = files ? (input ? queue.stagedInputPaths(files.paths, input) : [...files.paths]) : []
  const matching = [...(files?.heldInputs ?? [])].filter(
    (held) => paths.length === held.size && paths.every((path) => held.has(path))
  )
  // Two held messages naming the same files each take their own set; a retry re-adopts its leased one.
  const lease = matching.find((held) => !files?.leases.has(held)) ?? matching[0] ?? new Set(paths)
  files?.leases.add(lease)
  /** For an agent on this machine, which reads the files where they are. */
  const localInput = <T extends NativeChatStagedInput>(input: T): T =>
    paths.length ? rewriteUploadedStagedInput(input, new Map(paths.map((p) => [p, p]))) : input
  return {
    localInput,
    release: (input?: NativeChatStagedInput): void => {
      released = true
      if (files) {
        const owner = currentFiles(files)
        const released = input ? queue.stagedInputPaths(owner.paths, input) : [...lease]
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
      controls?: stagedUploads.StagedUploadPrepareControls
    ): Promise<T> => {
      if (!session.runtimeEnvironmentId) {
        return localInput(input)
      }
      const resolveScope = files ? currentFiles(files).scope : scope
      const combined = new Set(
        files ? queue.stagedInputPaths(currentFiles(files).paths, input) : []
      )
      const existing = await queue.resolveRestoredRemoteClientFiles(
        resolveScope,
        input,
        files ? currentFiles(files).paths : new Set<string>(),
        session.worktreeId
      )
      if (released || controls?.signal?.aborted) {
        throw new Error('Upload cancelled.')
      }
      if (existing.length) {
        const currentScope = files ? currentFiles(files).scope : scope
        for (const p of existing) {
          stageNativeChatDraftFile(currentScope, p, false)
          lease.add(p)
          combined.add(p)
        }
        files = files ? currentFiles(files) : staged.get(currentScope)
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
      const { sessionId, runtimeEnvironmentId } = session
      return stagedUploads.prepareStagedInputUploads(
        () => currentFiles(captured),
        input,
        [...combined],
        { sessionId, runtimeEnvironmentId },
        controls,
        canAbortPath
      )
    }
  }
}
