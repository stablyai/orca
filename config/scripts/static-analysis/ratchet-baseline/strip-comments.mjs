import { parseSync } from 'rolldown/utils'

/** `text` with each comment replaced by a space. Parsed, because a glob in a string looks like a comment. */
export function stripComments(text, file) {
  if (!text.includes('//') && !text.includes('/*')) {
    return text
  }
  const { comments, errors } = parseSync(file, text)
  if (errors.length > 0) {
    throw new Error(`Cannot parse ${file}, so its comments cannot be told from code.`)
  }
  return cutComments(text, comments)
}

/** `text` with a space for each comment, given where a parser found them. */
export function cutComments(text, comments) {
  let code = ''
  let copied = 0
  for (const { start, end } of comments) {
    code += `${text.slice(copied, start)} `
    copied = end
  }
  return code + text.slice(copied)
}
