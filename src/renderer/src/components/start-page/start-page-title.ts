import { botMentionLabel, splitBotMentions } from '#shared/bots/turns/bot-mention-context'
import { getMarkdownFenceRanges } from '#shared/markdown/markdown-fence-scanner'
import { basename } from '@/lib/path'
import type { Translate } from '@/i18n/use-translate'
import type { NativeChatComposerDraft } from '@/store/native-chat/drafts/native-chat-composer-draft-storage'
import {
  NATIVE_CHAT_PASTED_TEXT_TOKEN,
  nativeChatPastedTextLabel
} from '@/store/native-chat/drafts/native-chat-pasted-text-reference'
import {
  isNativeChatPastedImagePath,
  isNativeChatPastedTextPath
} from '#shared/native-chat/attachments/native-chat-image-label'
import { replaceImageReferences } from '#shared/native-chat/attachments/native-chat-image-reference'
import {
  isAbsoluteChatPath,
  nativeChatAttachmentDisplay
} from '#shared/native-chat/attachments/native-chat-text-attachment-references'

export const MAX_DRAFT_TITLE = 200

function withoutChips(text: string) {
  const parts = replaceImageReferences(text, () => '').split(NATIVE_CHAT_PASTED_TEXT_TOKEN)
  // The tokens are at the odd places.
  const written = parts.filter((_, index) => index % 2 === 0).join('')
  return { written, pasted: parts.length > 1 }
}

// An unmatched inline opener can still hide a file reference when its closing run arrives.
function hasOpenCodeSpan(text: string): boolean {
  if (!text.includes('`')) {
    return false
  }
  const incomplete = (part: string) =>
    part.includes('``') || part.replace(/`[^`\n]*`/g, '').includes('`')
  let start = 0
  for (const [from, to] of getMarkdownFenceRanges(text)) {
    // An unfinished fence header may still become ordinary text.
    if (from > text.lastIndexOf('\n') || incomplete(text.slice(start, from))) {
      return true
    }
    start = to
  }
  return text.endsWith('`') || incomplete(text.slice(start))
}

// A token cut by the boundary or Markdown that can close later needs the complete parser.
function prefixTitle(text: string): string | undefined {
  const prefix = text.slice(0, MAX_DRAFT_TITLE * 3)
  if (prefix.includes('[Bot: ')) {
    return
  }
  const { written } = withoutChips(prefix)
  // The longest chip suffix is "image:" plus a 200-character attachment id.
  if (
    written.length < MAX_DRAFT_TITLE ||
    /\[(?:Image|Pasted text)\]\(orca-[^)]{0,206}$/.test(written)
  ) {
    return
  }
  const lineBreak = written.lastIndexOf('\n')
  const lastLine = written.slice(lineBreak + 1)
  if (
    lineBreak !== -1 &&
    /^\s/.test(lastLine) &&
    (lineBreak < MAX_DRAFT_TITLE || written.includes('@') || written !== prefix)
  ) {
    return
  }
  const mayHavePath = /@(?:["'/\\]|[a-z]:)/i.test(written)
  if (mayHavePath && (/@["']|@\S*$/.test(written) || hasOpenCodeSpan(written))) {
    return
  }
  const title = (
    mayHavePath ? nativeChatAttachmentDisplay(written, isAbsoluteChatPath).text : written
  ).trim()
  // Leave room for an incomplete token opener at the end of the prefix.
  return title.length >= MAX_DRAFT_TITLE + '[Pasted text](orca-paste:'.length ? title : undefined
}

/** A task's own words, else the name of what is attached to it; blank for neither. */
export function startPageTaskTitle(
  { text, images }: Pick<NativeChatComposerDraft, 'text' | 'images'>,
  t: Translate
): string {
  if (text.length > MAX_DRAFT_TITLE * 3) {
    const title = prefixTitle(text)
    if (title) {
      return title
    }
  }
  // Keep bot names opaque to the file parser, including names containing a literal @/path.
  const labels: string[] = []
  const slot = (label: string) => `\uFFFC${labels.push(label) - 1}\uFFFC`
  const masked = text.includes('[Bot: ')
    ? splitBotMentions(text)
        .map((part) =>
          typeof part === 'string' ? part.replaceAll('\uFFFC', slot) : slot(botMentionLabel(part))
        )
        .join('')
    : text
  const { written, pasted } = withoutChips(masked)
  const task = nativeChatAttachmentDisplay(written, isAbsoluteChatPath)
  const labeled = labels.length
    ? task.text.replace(/\uFFFC(\d+)\uFFFC/g, (_, index) => labels[Number(index)])
    : task.text
  const [file] = [...task.paths, ...images.map((image) => image.path || image.unavailableName)]
  return (
    labeled.trim() || (file ? attachmentName(file, t) : pasted ? nativeChatPastedTextLabel(t) : '')
  )
}

function attachmentName(path: string, t: Translate): string {
  if (isNativeChatPastedImagePath(path)) {
    return t('components.native-chat.composer.pastedImageLabel', 'Pasted image')
  }
  return isNativeChatPastedTextPath(path) ? nativeChatPastedTextLabel(t) : basename(path)
}
