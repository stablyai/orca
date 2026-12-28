const LEADING_QUESTION = /^([^\n]{1,160}?\?)\s+(\S[\s\S]*)$/
// Splitting inside a link, code span or emphasis would break its markdown.
const MARKDOWN_SYNTAX = /[`[\]*_<>|~]|^\s*#/

/** The opening question and the explanation after it, when the text starts with a plain question. */
export function splitNativeChatQuestionLead(content: string): { lead: string; detail: string } {
  const match = LEADING_QUESTION.exec(content.trim())
  return match?.[1] && match[2] && !MARKDOWN_SYNTAX.test(match[1])
    ? { lead: match[1], detail: match[2] }
    : { lead: content, detail: '' }
}
