import type { CommentMarkdownExtension } from '@/components/comment-markdown/CommentMarkdown'

/** A caller's extension draws over the chat's own renderers instead of being dropped. */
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
  return {
    ...base,
    remarkPlugins: [...base.remarkPlugins, ...caller.remarkPlugins],
    sanitizeAttributes,
    components: { ...base.components, ...caller.components }
  }
}
