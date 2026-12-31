import type { NativeChatResolvedPathSink } from './use-native-chat-workspace-file-drop'
import { useCallback, useEffect, useLayoutEffect, useRef, type RefObject } from 'react'
import { translate } from '@/i18n/i18n'
import { NATIVE_FILE_DROP_MAX_PATHS } from '#shared/file-import/native-file-drop'
import {
  formatNativeChatFileReference,
  quoteNativeChatFileReference
} from '#shared/native-chat/input/composer/agent-image-paste'
import type {
  AttachmentInsertion,
  NativeChatComposerInput
} from '../../composer/editor/native-chat-composer-input'
import { isAgentInlineImagePath } from '#shared/native-chat/input/composer/agent-inline-image-types'
import { nativeChatAttachmentOwnerChangedNotice } from './native-chat-attachment-notices'
import {
  nativeChatWorkspaceAttachmentMismatchNotice,
  type NativeChatResolvedPathOptions
} from '../uploads/native-chat-resolved-path-ownership'

type ResolvedAttachmentPath = {
  path: string
  connectionId?: string | null
} & Omit<NativeChatResolvedPathOptions, 'operation'>

type ResolvedAttachmentBatch = {
  paths: ResolvedAttachmentPath[]
  insertion?: AttachmentInsertion
} & Pick<NativeChatResolvedPathOptions, 'operation'>

function cancelBatch({ operation, insertion }: ResolvedAttachmentBatch): void {
  operation?.cancel()
  insertion?.dispose()
}

type Args = {
  /** False when the agent takes no image input: an image is then referenced by path like any file. */
  acceptsImages?: boolean
  appendImageAttachments: (paths: { path: string; connectionId?: string | null }[]) => void
  attachmentTargetBlocked: (targetOwned?: boolean) => boolean
  caret: number
  disabled: boolean
  isComposing: () => boolean
  mountedRef: RefObject<boolean>
  noteAttachmentTargetBlocked: () => void
  setCaret: (caret: number) => void
  setDraft: (updater: (previous: string) => string) => void
  setNotice: (notice: string | null) => void
  textareaRef: RefObject<NativeChatComposerInput | null>
}

export function useNativeChatResolvedPathAttachments({
  acceptsImages = true,
  appendImageAttachments,
  attachmentTargetBlocked,
  caret,
  disabled,
  isComposing,
  mountedRef,
  noteAttachmentTargetBlocked,
  setCaret,
  setDraft,
  setNotice,
  textareaRef
}: Args): {
  attachResolvedPaths: NativeChatResolvedPathSink
  disabledRef: RefObject<boolean>
  flushPendingAttachments: () => void
} {
  const pendingResolvedBatchesRef = useRef<ResolvedAttachmentBatch[]>([])
  const pendingPathLimitRejectedRef = useRef(false)
  const disabledRef = useRef(disabled)

  useLayoutEffect(() => {
    disabledRef.current = disabled
    if (disabled) {
      const batches = pendingResolvedBatchesRef.current
      pendingResolvedBatchesRef.current = []
      batches.forEach(cancelBatch)
      pendingPathLimitRejectedRef.current = false
    }
  }, [disabled])

  const insertFileReferences = useCallback(
    (paths: string[], staged: readonly boolean[]) => {
      if (paths.length === 0) {
        return
      }
      const input = textareaRef.current
      if (input?.insertFileReferences) {
        input.insertFileReferences(paths, staged)
        return
      }
      const format = (path: string, index: number) =>
        staged[index] ? quoteNativeChatFileReference(path) : formatNativeChatFileReference(path)
      const references = paths.map(format).join(' ')
      const caretAtInsert = input?.selectionStart ?? caret
      setDraft((prev) => {
        const before = prev.slice(0, caretAtInsert)
        const after = prev.slice(caretAtInsert)
        const insertion = `${/\S$/u.test(before) ? ' ' : ''}${references} `
        setCaret(before.length + insertion.length)
        return before + insertion + after
      })
    },
    [caret, setCaret, setDraft, textareaRef]
  )

  const resolvedBatchIsCurrent = useCallback(
    (resolvedPaths: ResolvedAttachmentPath[], quiet = false): boolean => {
      if (resolvedPaths.some(({ destinationIsCurrent }) => destinationIsCurrent?.() === false)) {
        if (!quiet) {
          setNotice(nativeChatAttachmentOwnerChangedNotice())
        }
        return false
      }
      if (resolvedPaths.some(({ targetOwnerIsCurrent }) => targetOwnerIsCurrent?.() === false)) {
        if (!quiet) {
          setNotice(nativeChatWorkspaceAttachmentMismatchNotice())
        }
        return false
      }
      return true
    },
    [setNotice]
  )

  const applyResolvedPaths = useCallback(
    (
      batches: ResolvedAttachmentBatch[],
      focus: boolean,
      preserveNotice = false,
      intoScope = false
    ) => {
      try {
        const current = batches.filter(({ paths }) => {
          if (resolvedBatchIsCurrent(paths, intoScope)) {
            return true
          }
          preserveNotice = true
          return false
        })
        const paths = current.flatMap((batch) => batch.paths)
        const ownedBlocked =
          paths.some(({ targetOwnerIsCurrent }) => targetOwnerIsCurrent) &&
          attachmentTargetBlocked(true)
        const clientLocalBlocked =
          paths.some(({ targetOwnerIsCurrent }) => !targetOwnerIsCurrent) &&
          attachmentTargetBlocked(false)
        let attached = false
        for (const batch of current) {
          const attachable = batch.paths.filter(({ targetOwnerIsCurrent }) =>
            targetOwnerIsCurrent ? !ownedBlocked : !clientLocalBlocked
          )
          if (attachable.length === 0) {
            continue
          }
          if (batch.paths[0]?.preserveUploadNotice?.()) {
            preserveNotice = true
          }
          const filePaths: string[] = []
          const placements: AttachmentInsertion[] = []
          const staged: boolean[] = []
          if (batch.operation) {
            const collect = (
              paths: string[],
              points: AttachmentInsertion[] = [],
              pathsStaged = false
            ): void => {
              staged.push(...paths.map(() => pathsStaged))
              filePaths.push(...paths)
              placements.push(...points)
            }
            attached = batch.operation.apply(intoScope ? null : collect) || attached
          } else {
            const images = attachable.filter(
              ({ path }) => acceptsImages && isAgentInlineImagePath(path)
            )
            appendImageAttachments(images.map(({ path, connectionId }) => ({ path, connectionId })))
            filePaths.push(
              ...attachable.filter((path) => !images.includes(path)).map(({ path }) => path)
            )
            attached = true
          }
          const insertion = placements[0] ?? batch.insertion
          if (insertion && filePaths.length) {
            insertion.insert(filePaths, placements.length ? placements : undefined, staged)
            placements.forEach((p) => p.dispose())
          } else {
            insertFileReferences(filePaths, staged)
          }
        }
        if (!intoScope) {
          if (ownedBlocked || clientLocalBlocked) {
            noteAttachmentTargetBlocked()
          } else if (attached && !preserveNotice) {
            setNotice(null)
          }
          if (attached && focus && !current.some((batch) => batch.operation)) {
            requestAnimationFrame(() => textareaRef.current?.focus())
          }
        }
      } finally {
        batches.forEach(cancelBatch)
      }
    },
    [
      acceptsImages,
      appendImageAttachments,
      attachmentTargetBlocked,
      insertFileReferences,
      noteAttachmentTargetBlocked,
      resolvedBatchIsCurrent,
      setNotice,
      textareaRef
    ]
  )
  const applyRef = useRef(applyResolvedPaths)
  useLayoutEffect(() => {
    applyRef.current = applyResolvedPaths
  }, [applyResolvedPaths])
  useEffect(
    () => () => {
      const batches = pendingResolvedBatchesRef.current
      pendingResolvedBatchesRef.current = []
      if (disabledRef.current) {
        batches.forEach(cancelBatch)
      } else {
        batches.forEach((batch) => batch.insertion?.dispose())
        applyRef.current(
          batches.filter(({ operation }) => operation),
          false,
          true,
          true
        )
      }
    },
    [mountedRef]
  )

  const attachResolvedPaths = useCallback(
    (
      paths: string[],
      connectionId?: string | null,
      options: NativeChatResolvedPathOptions = {}
    ) => {
      const { operation: suppliedOperation, ...pathOptions } = options
      let operation = suppliedOperation
      try {
        if (paths.length === 0 || disabledRef.current) {
          return
        }
        if (
          !resolvedBatchIsCurrent(
            paths.map((path) => ({ path, ...pathOptions })),
            !mountedRef.current
          )
        ) {
          return
        }
        if (attachmentTargetBlocked(options.targetOwnerIsCurrent?.() === true)) {
          if (mountedRef.current) {
            noteAttachmentTargetBlocked()
          }
          return
        }
        if (isComposing() && (mountedRef.current || !operation)) {
          const pendingCount = pendingResolvedBatchesRef.current.reduce(
            (count, batch) => count + batch.paths.length,
            0
          )
          if (paths.length > NATIVE_FILE_DROP_MAX_PATHS - pendingCount) {
            pendingPathLimitRejectedRef.current = true
            setNotice(
              translate(
                'components.native-chat.composer.pendingAttachmentLimit',
                'Too many attachments are waiting. Finish composing before attaching more.'
              )
            )
            return
          }
          pendingResolvedBatchesRef.current.push({
            insertion: operation ? undefined : textareaRef.current?.captureInsertion?.(),
            paths: paths.map((path) => ({ path, connectionId, ...pathOptions })),
            operation
          })
          operation = undefined
          return
        }
        const batch = {
          paths: paths.map((path) => ({ path, connectionId, ...pathOptions })),
          operation
        }
        operation = undefined
        applyResolvedPaths([batch], options.focus !== false, false, !mountedRef.current)
      } finally {
        operation?.cancel()
      }
    },
    [
      applyResolvedPaths,
      attachmentTargetBlocked,
      isComposing,
      mountedRef,
      noteAttachmentTargetBlocked,
      resolvedBatchIsCurrent,
      textareaRef,
      setNotice
    ]
  )

  const flushPendingAttachments = useCallback(() => {
    const batches = pendingResolvedBatchesRef.current
    const preserveNotice = pendingPathLimitRejectedRef.current
    pendingResolvedBatchesRef.current = []
    pendingPathLimitRejectedRef.current = false
    if (disabledRef.current) {
      batches.forEach(cancelBatch)
      return
    }
    applyResolvedPaths(batches, false, preserveNotice)
  }, [applyResolvedPaths])

  return { attachResolvedPaths, disabledRef, flushPendingAttachments }
}
