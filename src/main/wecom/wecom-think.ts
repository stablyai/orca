// The one folded thinking block a WeCom stream may carry, and the answer that follows it.
import { redactBotText, withoutUnsafeText } from '#shared/bots/sharing/bot-text-scan'
import {
  WECOM_LIMITS,
  WECOM_THINK_CLOSE,
  WECOM_THINK_OPEN,
  splitWecomText,
  utf8Bytes
} from '#shared/connector-bot-wecom-contract'

/** The folded process stays small, so a long answer keeps the rest of the frame. */
const THINK_MAX_BYTES = 1_024
const THINK_TAGS_BYTES = utf8Bytes(`${WECOM_THINK_OPEN}${WECOM_THINK_CLOSE}`)
const ANSWER_GAP = '\n\n'

const THINK_TAG = /<\/?think>/gi

/** An agent or a quoted person may write their own tags; the turn keeps exactly one block. */
export function stripWecomThinkTags(text: string): string {
  return text.replace(THINK_TAG, '')
}

/** Activity is already redacted by the seam; a batch that still looks like a secret is dropped whole. */
export function wecomThinkText(text: string): string {
  const { text: redacted, leftOut } = redactBotText(withoutUnsafeText(text))
  if (leftOut > 0) {
    return ''
  }
  const clean = stripWecomThinkTags(redacted).trim()
  return clean ? splitWecomText(clean, THINK_MAX_BYTES - THINK_TAGS_BYTES)[0]! : ''
}

/** One `<think>` block, empty or filled, with nothing outside it yet. */
export function wecomThinkFrame(think: string): string {
  const clean = wecomThinkText(think)
  return `${WECOM_THINK_OPEN}${clean}${WECOM_THINK_CLOSE}`
}

/** Exactly one think block followed by the answer; the answer wins when both will not fit one frame. */
export function wecomAnswerFrame(
  think: string,
  answer: string,
  maxBytes: number = WECOM_LIMITS.streamContentMaxBytes
): string {
  const words = stripWecomThinkTags(answer)
  const clean = wecomThinkText(think)
  const block = clean ? `${WECOM_THINK_OPEN}${clean}${WECOM_THINK_CLOSE}` : ''
  if (block && utf8Bytes(block) + utf8Bytes(ANSWER_GAP) + utf8Bytes(words) <= maxBytes) {
    return `${block}${ANSWER_GAP}${words}`
  }
  return words
}
