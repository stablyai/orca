import { NativeChatMarkdown } from './markdown/NativeChatMarkdown'
import { NativeChatCodeBlock } from './markdown/code/NativeChatCodeBlock'

/** Well past the lines a cut answer shows, and cheap to parse as each card mounts. */
const ANSWER_PREVIEW_MAX_CHARS = 1_000

function answerPreview(answer: string): string | null {
  if (answer.length <= ANSWER_PREVIEW_MAX_CHARS) {
    return null
  }
  const lineBreak = answer.lastIndexOf('\n', ANSWER_PREVIEW_MAX_CHARS)
  // An early break before one long paragraph would leave the cut box nearly empty.
  return answer.slice(
    0,
    lineBreak > ANSWER_PREVIEW_MAX_CHARS / 2 ? lineBreak : ANSWER_PREVIEW_MAX_CHARS
  )
}

/** A request card's answer as its row's details, with a short start for long ones. */
export function botRequestAnswerDetails(
  answer: string,
  cardId: string
): { details: React.JSX.Element; detailsPreview?: React.JSX.Element } {
  const preview = answerPreview(answer)
  // A preview may end mid-block, so it draws as text still arriving, with no button to copy cut code.
  const answerMarkdown = (content: string, streaming = false) => (
    <NativeChatMarkdown
      rowKey={cardId}
      content={content}
      streaming={streaming}
      variant="document"
      className="text-sm [&>:first-child]:mt-0 [&>:last-child]:mb-0"
      renderCodeBlock={streaming ? undefined : NativeChatCodeBlock}
    />
  )
  return {
    details: answerMarkdown(answer),
    detailsPreview: preview === null ? undefined : answerMarkdown(preview, true)
  }
}
