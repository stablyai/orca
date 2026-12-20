// The words a phone row says for one step: what it was for, never a wall of shell.
import { nativeChatToolInputText } from '../../../../../../src/shared/native-chat/tools/native-chat-tool-input-text'
import type { NativeChatToolLineLabel } from '../../../../../../src/shared/native-chat/tools/native-chat-tool-line-label'
import type { Translate } from '../../../../i18n/mobile-i18n'
import { nativeChatLooksLikeCommand } from '../../../../../../src/shared/native-chat/tools/native-chat-tidy-command'

/** The agent's own short description of a shell call (Claude's Bash sends one); null when it has none
 *  or the "description" is the command itself. */
export function mobileNativeChatStepDescription(input: unknown): string | null {
  const description = nativeChatToolInputText(input, 'description')?.trim()
  return description && !nativeChatLooksLikeCommand(description) ? description : null
}

/** The skill a Skill step loaded ("orchestration"), or null for any other step. */
export function mobileNativeChatLoadedSkill(name: string, input: unknown): string | null {
  if (name !== 'Skill' || typeof input !== 'object' || input === null || !('skill' in input)) {
    return null
  }
  return typeof input.skill === 'string' && input.skill.trim() ? input.skill.trim() : null
}

/** The first sentence of a result, on one line. */
export function mobileNativeChatFirstSentence(text: string): string {
  const line = text.replace(/\s+/g, ' ').trim()
  const end = line.search(/[.!?](?:\s|$)/)
  return end > 0 ? line.slice(0, end + 1) : line
}

/** A preview with its sender's name dropped from the front, as mail often opens with its own title. */
export function mobileNativeChatWithoutLeadingName(preview: string, name: string): string {
  const trimmed = name.trim()
  if (!trimmed || !preview.toLocaleLowerCase().startsWith(trimmed.toLocaleLowerCase())) {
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

/** A subagent's answer from the result its spawn call returned: Claude frames it with a column-zero
 *  `[Subagent hand-back]` line (a note for the model), then indents every report line two spaces. */
export function mobileNativeChatSubagentReport(output: string): string {
  const lines = output.split('\n')
  const frame = lines.findLastIndex((line) => line.startsWith('[Subagent hand-back]'))
  return frame === -1
    ? output.trim()
    : lines
        .slice(frame + 1)
        .map((line) => line.replace(/^ {2}/, ''))
        .join('\n')
        .trim()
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
