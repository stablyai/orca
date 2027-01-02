import type { CommentMarkdownExtension } from '@/components/comment-markdown/CommentMarkdown'

/** A caller's extension draws over the chat's own renderers. */
export function withCallerExtension(
  base: CommentMarkdownExtension,
  caller: CommentMarkdownExtension | undefined
): CommentMarkdownExtension {
  if (!caller) {
    return base
  }
  const sanitizeAttributes = { ...base.sanitizeAttributes }
  for (const [tag, names] of Object.entries(caller.sanitizeAttributes)) {
    sanitizeAttributes[tag] = [...(sanitizeAttributes[tag] ?? []), ...names]
  }
  // Omitted markers mean unknown grammar, which must survive the merge.
  const markersKnown = !caller.remarkPlugins.length || caller.extraFlowSyntaxMarkers
  return {
    remarkPlugins: [...base.remarkPlugins, ...caller.remarkPlugins],
    rehypePlugins: [...(base.rehypePlugins ?? []), ...(caller.rehypePlugins ?? [])],
    extraFlowSyntaxMarkers:
      base.extraFlowSyntaxMarkers && markersKnown
        ? [...base.extraFlowSyntaxMarkers, ...(caller.extraFlowSyntaxMarkers ?? [])]
        : undefined,
    sanitizeAttributes,
    components: { ...base.components, ...caller.components }
  }
}
