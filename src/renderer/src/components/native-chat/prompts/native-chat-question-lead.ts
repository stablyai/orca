// The ? must end a word, so "a ? b : c" stays whole; the detail keeps its first line's indentation.
const LEADING_QUESTION =
  /^([^\n]{0,159}?[^\s\\][?？])(?:(?:[ \t]*\r?\n)+|[ \t]+|(?<=？)(?![?？!！」』”’）)]))(?=\s*\S)([\s\S]*)$/
// Splitting inside a link, code span, formula, emphasis or list would break its markdown.
const MARKDOWN_SYNTAX = /[`$[\]*_<>|~]|^(?:#|[-+]\s|\d+[.)]\s)/
const OPEN_PARENTHESIS = /[(（][^)）]*$/
const URL_AT_END = /:\/\/\S*$/
const SETEXT_UNDERLINE = /^\s*(?:=+|-+)\s*(?:\n|$)/
// Agents type • as a bullet, which Markdown leaves as plain text.
const TYPED_BULLET = /^([ \t]*)•[ \t]+/gm
const ONLY_ANOTHER_QUESTION = /^[^\n]*[?？]\s*$/

/** The opening question and the explanation after it, when the text starts with a plain question. */
export function splitNativeChatQuestionLead(content: string): { lead: string; detail: string } {
  const [, lead = '', detail = ''] = LEADING_QUESTION.exec(content.trim()) ?? []
  const plain =
    lead !== '' &&
    ![MARKDOWN_SYNTAX, OPEN_PARENTHESIS, URL_AT_END].some((syntax) => syntax.test(lead)) &&
    ![SETEXT_UNDERLINE, ONLY_ANOTHER_QUESTION].some((syntax) => syntax.test(detail))
  if (!plain) {
    return { lead: content, detail: '' }
  }
  return { lead, detail: detail.includes('```') ? detail : detail.replace(TYPED_BULLET, '$1- ') }
}
