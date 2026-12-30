// The words a phone row says for one step: what it was for, never a wall of shell.
import { foldSearchText } from '../../../../../../src/shared/locale-lowercase-index'
import { MAX_TOOL_PREVIEW_LENGTH } from '../../../../../../src/shared/native-chat/tools/native-chat-tool-preview-prefix'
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
const BRACKET_OR_SENTENCE_END =
  /„[^„“\n]*“|‚[^‚‘\n]*‘|«[^«»\n]*»|»[^»«\n]*«|‘[^‘’\n]*’|(?<!\d)"[^"]*"|"(?!\s)[^"\n]*(?<!\d)"(?![\p{L} ]+")|(?<=[\p{L}\p{Co}])’|(?<![\d\p{Script=Latin}])'(?!s\b)[^'\n]*'|([\p{Ps}\p{Pi}])|([\p{Pe}\p{Pf}])|([。！？])(?![。！？.!?\p{Pe}\p{Pf}])/gu

function sentenceEndOutsideLabel(first: string): number {
  // Ignore marks within a label like 「削除しますか？元に戻せません」.
  let depth = 0
  let end = 0
  let endDepth = 0
  for (const { 1: open, 2: close, 3: stop, index } of first.matchAll(BRACKET_OR_SENTENCE_END)) {
    if (open) {
      depth += 1
    } else if (close) {
      depth = Math.max(0, depth - 1)
      if (depth < endDepth) {
        end = 0
      }
    } else if (!end && stop && index > 0) {
      // Keep the first stop until its enclosing bracket closes.
      end = index
      endDepth = depth
      if (!depth) {
        break
      }
    }
  }
  return end
}

/** The first sentence of a result, while inline code is masked. */
export function mobileNativeChatFirstSentence(
  text: string,
  restore?: (value: string) => string
): string {
  const report = text.trim()
  // The period of a list number ("1. ") opening a line does not end a sentence.
  const spaced = report.search(/[.!?](?=\s|$)(?<!^[ \t]*\d+\.)/m)
  const first = spaced > 0 ? report.slice(0, spaced + 1) : report
  if (!/[。！？]/.test(first)) {
    return first
  }
  let end = sentenceEndOutsideLabel(first)
  // Count letters hidden by inline code without exposing its punctuation.
  const cjk = first.search(CHINESE_OR_JAPANESE)
  if (cjk < 0) {
    return end && restore && mostlyChineseOrJapanese(restore(first.slice(0, end)))
      ? first.slice(0, end + 1)
      : first
  }
  const prefix = first.slice(0, cjk)
  const startsWithCjk = !/[\p{L}\p{Co}]/u.test(prefix)
  // A long quote can hide a whole paragraph. Keep a single quoted label intact.
  if (startsWithCjk && (end || first.length) > MAX_TOOL_PREVIEW_LENGTH && !/[(（]/.test(first)) {
    const [inner, next] = first.matchAll(/[。！？](?![。！？.!?\p{Pe}\p{Pf}])/gu)
    if (inner?.index && (!end || (next && next.index < end))) {
      end = inner.index
    }
  }
  if (!end) {
    return first
  }
  const before = first.slice(0, end)
  const after = first.slice(end + 1)
  if (
    /\p{Script=Hangul}/u.test(prefix) &&
    /^[^\s\p{Script=Hangul}]*[^\S\n]+\p{Script=Hangul}/u.test(after)
  ) {
    return first
  }
  // A leading identifier can outweigh a short report, especially before a Japanese particle.
  const latinWords = /\p{Script=Latin}\s+\p{Script=Latin}+\s+$/u.test(prefix)
  const afterIdentifier =
    (cjk < end || first[end] === '。' || /。./u.test(after)) &&
    /^[\p{L}…]/u.test(after) &&
    (/^\p{Script=Hiragana}/u.test(first.slice(cjk)) ||
      (!latinWords && (after.includes('。') || !/[.!?]$/.test(first))))
  const continues = first[end] === '。' || CHINESE_OR_JAPANESE.test(after)
  if (/^\s*\n/.test(after) || (continues && (startsWithCjk || afterIdentifier))) {
    return first.slice(0, end + 1)
  }
  // Count the letters in code too, as in “`API` 保存！ label was renamed.”
  return mostlyChineseOrJapanese(restore?.(before) ?? before) ? first.slice(0, end + 1) : first
}

function mostlyChineseOrJapanese(text: string): boolean {
  let balance = 0
  for (const letter of text) {
    if (CHINESE_OR_JAPANESE.test(letter)) {
      balance++
    } else if (/\p{L}/u.test(letter)) {
      balance--
    }
  }
  return balance > 0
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
