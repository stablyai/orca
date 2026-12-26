import { useRef, type MutableRefObject } from 'react'
import type { RichMarkdownEditorCodec } from './rich-markdown-source-transport'
import { serializeRichMarkdownForReconcile } from './rich-markdown-reconcile-serializer'
import { createRichMarkdownImageResolverContext } from '../images/rich-markdown-image-context'
import type { RichMarkdownHtmlSuperscriptLinkContext } from '../citations/rich-markdown-html-superscript-link-context'
import { useFileOwnerRuntimeTarget } from '@/runtime/rpc/targets/use-worktree-runtime-target'

type ReconcileRoundTripParams = {
  codec: RichMarkdownEditorCodec
  htmlSuperscriptLinkContext: RichMarkdownHtmlSuperscriptLinkContext
  filePath: string
  externalSshTargetId?: string
  runtimeEnvironmentId?: string | null
  worktreeId: string
  worktreeRoot: string | null
}

/** Refresh the safety serializer’s ref with live codec/link/image context each render; only commits invoke the expensive reparse. */
export function useRichMarkdownReconcileRoundTrip({
  codec,
  htmlSuperscriptLinkContext,
  filePath,
  externalSshTargetId,
  runtimeEnvironmentId,
  worktreeId,
  worktreeRoot
}: ReconcileRoundTripParams): MutableRefObject<(markdown: string) => string | null> {
  const runtimeTarget = useFileOwnerRuntimeTarget(worktreeId, runtimeEnvironmentId)
  const ref = useRef<(markdown: string) => string | null>(() => null)
  ref.current = (markdown) =>
    serializeRichMarkdownForReconcile(markdown, {
      allowTagsInDetailsCode: codec.allowTagsInDetailsCode,
      htmlSuperscriptLinkContext,
      imageResolverContext: createRichMarkdownImageResolverContext({
        filePath,
        externalSshTargetId,
        runtimeTarget,
        worktreeId,
        worktreeRoot
      })
    })
  return ref
}
