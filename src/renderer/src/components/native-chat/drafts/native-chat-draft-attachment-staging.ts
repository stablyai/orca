import { formatNativeChatFileReference } from '../../../../../shared/native-chat/input/composer/agent-image-paste'
import { nativeChatTextAttachmentParts } from '../../../../../shared/native-chat/attachments/native-chat-text-attachment-references'
import type { NativeChatComposerDraft } from './native-chat-composer-draft-storage'
import {
  browserAttachmentTokensIn,
  releaseBrowserAttachmentFiles,
  replaceBrowserAttachmentReferences
} from '@/lib/files/drop/browser-attachment-files'
import {
  browserTokenAttempt,
  stagedBrowserReference,
  stagedTextReferences,
  findDeadBrowserTokens,
  indexStagedUploadResult,
  settleStagedUploads,
  stagedUploadPath
} from './native-chat-staged-browser-tokens'

export type NativeChatStagedInput = {
  text: string
  attachments?: readonly { path: string }[]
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
  /** Tokens whose bytes this renderer could not read; each stays dead until it leaves staging. */
  unreadable: Set<string>
  /** The whole draft was released (removed draft or creation): its in-flight sends end without a hand-back. */
  revoked?: true
}
const staged = new Map<string, StagedFiles>()

function currentFiles(files: StagedFiles): StagedFiles {
  return files.movedTo ? currentFiles(files.movedTo) : files
}

function inputPaths(files: StagedFiles, input: NativeChatStagedInput): string[] {
  const referenced = new Set(stagedTextReferences(input.text, (path) => files.paths.has(path)))
  return [...files.paths].filter(
    (path) => input.attachments?.some((image) => image.path === path) || referenced.has(path)
  )
}

export function hasNativeChatStagedFiles(scope: string): boolean {
  return (staged.get(scope)?.paths.size ?? 0) > 0
}

export function stageNativeChatDraftFile(scope: string, path: string): void {
  let files = staged.get(scope)
  if (!files) {
    files = {
      paths: new Set(),
      draftPaths: new Set(),
      heldInputs: new Set(),
      leases: new Set(),
      textReferences: new Set(),
      uploads: new Map(),
      unreadable: new Set()
    }
    staged.set(scope, files)
  }
  files.paths.add(path)
  files.draftPaths.add(path)
}

export function moveNativeChatStagedFiles(from: string, to: string): void {
  if (from === to) {
    return
  }
  const files = staged.get(from)
  if (!files) {
    return
  }
  const existing = staged.get(to)
  if (existing) {
    existing.paths.forEach((path) => files.paths.add(path))
    existing.draftPaths.forEach((path) => files.draftPaths.add(path))
    existing.leases.forEach((lease) => files.leases.add(lease))
    existing.heldInputs.forEach((held) => files.heldInputs.add(held))
    existing.unreadable.forEach((token) => files.unreadable.add(token))
    for (const [target, uploads] of existing.uploads) {
      const held = files.uploads.get(target) ?? new Map<string, Promise<string>>()
      uploads.forEach((upload, path) => held.set(path, held.get(path) ?? upload))
      files.uploads.set(target, held)
    }
    existing.movedTo = files
  }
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
    files.textReferences = new Set(stagedTextReferences(draft?.text ?? '', () => true))
  }
  const images = new Set(draft?.images.map(({ path }) => path))
  const pasted = new Set(Object.values(draft?.pastedTextFiles ?? {}))
  files.draftPaths = new Set(
    [...files.paths].filter((path) => {
      if (images.has(path) || pasted.has(path)) {
        return true
      }
      return files.textReferences.has(path)
    })
  )
  pruneFiles(files)
}

export function holdNativeChatStagedInput(scope: string, input: NativeChatStagedInput): void {
  const files = staged.get(scope)
  if (files) {
    files.heldInputs.clear()
    files.heldInputs.add(new Set(inputPaths(files, input)))
    pruneFiles(files)
  }
}

function releaseFiles(files: StagedFiles, paths: string[]): void {
  releaseBrowserAttachmentFiles(paths)
  for (const path of paths) {
    files.paths.delete(path)
    files.draftPaths.delete(path)
    files.textReferences.delete(path)
    files.unreadable.delete(path)
    files.uploads.forEach((uploads) => uploads.delete(path))
  }
  if (!files.paths.size) {
    for (const [scope, held] of staged) {
      if (held === files) {
        staged.delete(scope)
      }
    }
  }
}

export function releaseNativeChatStagedFiles(scope: string): void {
  const files = staged.get(scope)
  if (files) {
    files.revoked = true
    releaseFiles(files, [...files.paths])
  }
}

/** Keep the submitted files across draft moves, and retain successful uploads after a partial failure. */
export function captureNativeChatStagedInput(scope: string, input?: NativeChatStagedInput) {
  const files = staged.get(scope)
  const paths = files ? (input ? inputPaths(files, input) : [...files.paths]) : []
  const lease =
    [...(files?.heldInputs ?? [])].find(
      (held) => paths.length === held.size && paths.every((path) => held.has(path))
    ) ?? new Set(paths)
  files?.leases.add(lease)
  const tokens = input ? browserAttachmentTokensIn(input) : { images: [], references: [] }
  return {
    /** Staged files, or browser tokens with nothing staged (a restored draft), which prepare refuses by name. */
    needsPrepare:
      (files?.paths.size ?? 0) > 0 || tokens.images.length + tokens.references.length > 0,
    release: (input?: NativeChatStagedInput): void => {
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
      session: { sessionId: string; runtimeEnvironmentId: string | null },
      /** False once the send this prepares was stopped, dropped or discarded. */
      active: () => boolean = () => true
    ): Promise<T> => {
      const { images, references } = browserAttachmentTokensIn(input)
      const staged = (path: string): boolean => !!files && currentFiles(files).paths.has(path)
      const named = references.map((token) => stagedBrowserReference(token, staged))
      const tokens = [...new Set([...images, ...named])]
      const { settled, refuse } = browserTokenAttempt(
        () => (files ? currentFiles(files) : undefined),
        tokens,
        active
      )
      if (tokens.length > 0) {
        const dead = await settled(
          findDeadBrowserTokens(tokens, files ? currentFiles(files) : undefined)
        )
        if (!session.runtimeEnvironmentId) {
          // Only a paired server can take browser bytes; no token may leave as text.
          tokens.forEach((t) => dead.add(t))
        }
        if (dead.size > 0) {
          refuse(dead)
        }
      }
      if (!files || !session.runtimeEnvironmentId) {
        return input
      }
      const paths = inputPaths(currentFiles(files), input)
      if (!paths.length) {
        return input
      }
      const { prepareNativeChatSessionAttachmentUpload, uploadNativeChatSessionAttachmentPaths } =
        await settled(import('../attachments/uploads/native-chat-session-attachment-upload'))
      const { resolveNativeChatRuntimeSessionAttachmentOwner } = await settled(
        import('../attachments/uploads/native-chat-attachment-owner')
      )
      const owner = resolveNativeChatRuntimeSessionAttachmentOwner({
        sessionId: session.sessionId,
        runtimeEnvironmentId: session.runtimeEnvironmentId
      })
      if (owner.kind !== 'runtime-session') {
        throw new Error('The chat attachment host is unavailable.')
      }
      const prepared = await settled(prepareNativeChatSessionAttachmentUpload(owner))
      if (!prepared.ok) {
        throw new Error(prepared.notice)
      }
      const ownerFiles = currentFiles(files)
      const key = JSON.stringify(prepared.target)
      const uploads = ownerFiles.uploads.get(key) ?? new Map<string, Promise<string>>()
      ownerFiles.uploads.set(key, uploads)
      // This attempt's own promises, taken now: a concurrent eviction cannot leave one missing.
      const pending = new Map<string, Promise<string>>()
      const missing: string[] = []
      for (const path of paths) {
        const cached = uploads.get(path)
        if (cached) {
          pending.set(path, cached)
        } else {
          missing.push(path)
        }
      }
      if (missing.length) {
        const upload = uploadNativeChatSessionAttachmentPaths(missing, prepared.target).then(
          indexStagedUploadResult
        )
        for (const source of missing) {
          const saved = upload.then((indexed) => stagedUploadPath(indexed, source))
          uploads.set(source, saved)
          pending.set(source, saved)
          void saved.catch(() => {
            const currentUploads = currentFiles(files).uploads.get(key)
            if (currentUploads?.get(source) === saved) {
              currentUploads.delete(source)
            }
          })
        }
      }
      const { uploaded, unreadable, hostFailure } = await settled(settleStagedUploads(pending))
      if (unreadable.size > 0) {
        refuse(unreadable)
      }
      if (hostFailure) {
        throw hostFailure.error
      }
      const stored = (path: string): string | undefined => {
        const saved = uploaded.get(path)
        return saved === undefined ? undefined : formatNativeChatFileReference(saved)
      }
      // Browser files a quote or `@` span hides from the ordinary parser are rewritten by the guards' scan.
      const text = replaceBrowserAttachmentReferences(
        nativeChatTextAttachmentParts(input.text, true, (path) => uploaded.has(path))
          .map((part) => (part.path ? stored(part.path)! : part.text))
          .join(''),
        stored
      )
      return {
        ...input,
        text,
        attachments: input.attachments?.map((image) => ({
          ...image,
          path: uploaded.get(image.path) ?? image.path
        }))
      }
    }
  }
}
