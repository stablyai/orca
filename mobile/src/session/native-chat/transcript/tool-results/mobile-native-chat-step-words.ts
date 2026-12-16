// The words a phone row says for one step: what it was for, never a wall of shell.
import { nativeChatToolInputText } from '../../../../../../src/shared/native-chat/tools/native-chat-tool-input-text'

/** The agent's own short description of a shell call (Claude's Bash sends one); null when it has none
 *  or the "description" is the command itself. */
export function mobileNativeChatStepDescription(input: unknown): string | null {
  const description = nativeChatToolInputText(input, 'description')?.trim()
  return description && !mobileNativeChatLooksLikeCommand(description) ? description : null
}

const SHELL_MARKS = /(?:&&|\|\||[;|<>`]|\$\(|\$\{|^\s*[\w.-]+=|^\s*[~/.])/

/** Shell syntax, an assignment or a path: text a person wouldn't write as a label. */
export function mobileNativeChatLooksLikeCommand(text: string): boolean {
  return SHELL_MARKS.test(text)
}

const LEADING_CD = /^\s*cd\s+(?:"[^"]*"|'[^']*'|\S+)\s*(?:&&|;)\s*/
const LEADING_ASSIGNMENT = /^\s*(?:export\s+)?[A-Za-z_][\w]*=(?:"[^"]*"|'[^']*'|\S*)\s+/

/** A command cut to what it runs: no leading `cd … &&` or variable assignments, and its first line only. */
export function mobileNativeChatTidyCommand(command: string): string {
  let text = command.split('\n').find((line) => line.trim().length > 0) ?? command
  for (let previous = ''; previous !== text;) {
    previous = text
    text = text.replace(LEADING_CD, '').replace(LEADING_ASSIGNMENT, '')
  }
  return text.trim()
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
