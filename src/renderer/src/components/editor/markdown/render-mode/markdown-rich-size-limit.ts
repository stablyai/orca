import {
  MARKDOWN_RENDER_OVERRIDE_MAX_MATH_EXPRESSIONS,
  RICH_MARKDOWN_MAX_MATH_EXPRESSIONS,
  RICH_MARKDOWN_MAX_SIZE_BYTES
} from '../../../../../../shared/editor/markdown/rich-markdown-size-limit'
import { exceedsMarkdownMathExpressionLimit } from './markdown-math-complexity'

// Even overrides build whole documents synchronously; larger previews previously blocked for seconds and retained gigabytes.
export const MARKDOWN_RENDER_OVERRIDE_MAX_SIZE_BYTES = 1024 * 1024

const markdownSizeEncoder = new TextEncoder()
// Reuse the buffer to avoid allocating large byte arrays on render-time content checks.
const markdownSizeBuffer = new Uint8Array(
  Math.max(RICH_MARKDOWN_MAX_SIZE_BYTES, MARKDOWN_RENDER_OVERRIDE_MAX_SIZE_BYTES) + 1
)

function exceedsUtf8ByteLimit(content: string, limit: number): boolean {
  // Why: each UTF-16 unit encodes to 1-3 bytes, so most sizes resolve without encoding.
  if (content.length > limit) {
    return true
  }
  if (content.length * 3 <= limit) {
    return false
  }
  const probe = markdownSizeEncoder.encodeInto(content, markdownSizeBuffer.subarray(0, limit + 1))
  // encodeInto never writes partial code points; unread multibyte text can remain even when written equals the limit.
  return probe.written > limit || probe.read < content.length
}

export function exceedsMarkdownRichModeSizeLimit(markdownContent: string): boolean {
  return exceedsUtf8ByteLimit(markdownContent, RICH_MARKDOWN_MAX_SIZE_BYTES)
}

export function exceedsMarkdownRenderOverrideSizeLimit(markdownContent: string): boolean {
  return exceedsUtf8ByteLimit(markdownContent, MARKDOWN_RENDER_OVERRIDE_MAX_SIZE_BYTES)
}

export function exceedsMarkdownRichModeMathLimit(markdownContent: string): boolean {
  return exceedsMarkdownMathExpressionLimit(markdownContent, RICH_MARKDOWN_MAX_MATH_EXPRESSIONS)
}

export function exceedsMarkdownRenderOverrideMathLimit(markdownContent: string): boolean {
  return exceedsMarkdownMathExpressionLimit(
    markdownContent,
    MARKDOWN_RENDER_OVERRIDE_MAX_MATH_EXPRESSIONS
  )
}

export function exceedsMarkdownRichModeRenderLimit(markdownContent: string): boolean {
  return (
    exceedsMarkdownRichModeSizeLimit(markdownContent) ||
    exceedsMarkdownRichModeMathLimit(markdownContent)
  )
}

export function exceedsMarkdownRenderOverrideLimit(markdownContent: string): boolean {
  return (
    exceedsMarkdownRenderOverrideSizeLimit(markdownContent) ||
    exceedsMarkdownRenderOverrideMathLimit(markdownContent)
  )
}

export function canRenderMarkdownAtSize(markdownContent: string, sizeOverridden: boolean): boolean {
  return sizeOverridden
    ? !exceedsMarkdownRenderOverrideLimit(markdownContent)
    : !exceedsMarkdownRichModeRenderLimit(markdownContent)
}
