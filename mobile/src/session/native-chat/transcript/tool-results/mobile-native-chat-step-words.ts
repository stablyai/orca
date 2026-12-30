// The words a phone row says for one step: what it was for, never a wall of shell.
import { foldSearchText } from '../../../../../../src/shared/locale-lowercase-index'
import type { NativeChatToolLineLabel } from '../../../../../../src/shared/native-chat/tools/native-chat-tool-line-label'
import type { Translate } from '../../../../i18n/mobile-i18n'

/** The skill a Skill step loaded ("orchestration"), or null for any other step. */
export function mobileNativeChatLoadedSkill(name: string, input: unknown): string | null {
  if (name !== 'Skill' || typeof input !== 'object' || input === null || !('skill' in input)) {
    return null
  }
  return typeof input.skill === 'string' && input.skill.trim() ? input.skill.trim() : null
}

const CHINESE_OR_JAPANESE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー]/u
// An English or Korean sentence whose first Chinese or Japanese words are a quoted label.
const OPENS_WITH_QUOTED_LABEL = /\p{L}[^\p{L}]*(?![(（])[\p{Ps}\p{Pi}"']$/u
const BRACKET_OR_SENTENCE_END = /[(（)）]|[\u3002\uFF01\uFF1F](?![.!?\uFF01\uFF1F\p{Pe}\p{Pf}"'])/gu

/** Where the first sentence stops if it is Chinese or Japanese, which put no space after `。`; else -1. */
function fullWidthSentenceEnd(report: string): number {
  let depth = 0
  let end = -1
  for (const { 0: mark, index } of report.matchAll(BRACKET_OR_SENTENCE_END)) {
    if (mark === '(' || mark === '（') {
      depth += 1
    } else if (mark === ')' || mark === '）') {
      depth = Math.max(0, depth - 1)
    } else if (depth === 0) {
      end = index
      break
    }
  }
  const sentence = report.slice(0, Math.max(end, 0))
  if (OPENS_WITH_QUOTED_LABEL.test(sentence.slice(0, sentence.search(CHINESE_OR_JAPANESE)))) {
    return -1
  }
  const letters = sentence.match(/\p{L}/gu) ?? []
  const own = letters.filter((letter) => CHINESE_OR_JAPANESE.test(letter))
  return own.length * 2 > letters.length ? end : -1
}

/** The first sentence of a result, on one line. */
export function mobileNativeChatFirstSentence(text: string): string {
  const report = text.trim()
  // The period of a list number ("1. ") opening a line does not end a sentence.
  const spaced = report.search(/[.!?](?=\s|$)(?<!^[ \t]*\d+\.)/m)
  const ends = [spaced, fullWidthSentenceEnd(report)].filter((end) => end > 0)
  return (ends.length > 0 ? report.slice(0, Math.min(...ends) + 1) : report).replace(/\s+/g, ' ')
}

/** A preview with its sender's name dropped from the front, as mail often opens with its own title. */
export function mobileNativeChatWithoutLeadingName(preview: string, name: string): string {
  const trimmed = name.trim()
  if (!trimmed || foldSearchText(preview.slice(0, trimmed.length)) !== foldSearchText(trimmed)) {
    return preview
  }
  const after = preview.slice(trimmed.length)
  // Only a whole name: "Ana" leaves "Analysis complete" as it is.
  if (/^[\p{L}\p{N}_]/u.test(after)) {
    return preview
  }
  const rest = after.replace(/^[\s:,·—-]+/, '')
  return rest.length > 0 ? rest : preview
}

/** A step's run time for its row and sheet; null under a second, which is not worth a word. */
export function mobileNativeChatStepDuration(durationMs: unknown, t: Translate): string | null {
  if (typeof durationMs !== 'number' || !Number.isFinite(durationMs) || durationMs < 0) {
    return null
  }
  // Under a second is not worth a word on the row.
  if (durationMs < 1000) {
    return null
  }
  const totalSeconds = Math.floor(durationMs / 1000)
  const seconds = totalSeconds % 60
  const minutes = Math.floor(totalSeconds / 60)
  if (totalSeconds < 60) {
    return t('chat.nativeChatToolLine.durationSeconds', '{{seconds}}s', { seconds })
  }
  if (minutes < 60) {
    return t('chat.nativeChatToolLine.durationMinutes', '{{minutes}}m {{seconds}}s', {
      minutes,
      seconds
    })
  }
  return t('chat.nativeChatToolLine.durationHours', '{{hours}}h {{minutes}}m {{seconds}}s', {
    hours: Math.floor(minutes / 60),
    minutes: minutes % 60,
    seconds
  })
}

/** The whole command a mobile step sheet should show, even when desktop leaves `commandDetail` null. */
export function mobileNativeChatStepCommandDetail(
  label: Pick<
    NativeChatToolLineLabel,
    'command' | 'commandDetail' | 'fullCommand' | 'target'
  > | null
): string | null {
  if (!label?.command) {
    // A generic row (e.g. an ACP title) that carries a command opens to it, as desktop's does.
    return label?.commandDetail ?? null
  }
  const command = label.commandDetail ?? label.fullCommand ?? (label.target || null)
  return command && command.trim().length > 0 ? command : null
}

/** Whether a mobile step hides any part of its command behind a description, tidying, or clipping. */
export function mobileNativeChatStepHasHiddenCommand({
  commandDetail,
  description,
  target
}: {
  commandDetail: string | null
  description: string | null
  target: string
}): boolean {
  return commandDetail !== null && (description !== null || commandDetail.trim() !== target.trim())
}

/** Only a failing nonzero integer exit code is news; 0 or absent stays quiet. */
export function mobileNativeChatStepExitCode(exitCode: unknown): number | undefined {
  return typeof exitCode === 'number' && Number.isSafeInteger(exitCode) && exitCode !== 0
    ? exitCode
    : undefined
}
