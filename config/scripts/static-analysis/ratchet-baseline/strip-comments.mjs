import { createRequire } from 'node:module'

let rolldownUtils
function getRolldownUtils() {
  return (rolldownUtils ??= createRequire(import.meta.url)('rolldown/utils'))
}

function parseSource(text, file) {
  const parsed = getRolldownUtils().parseSync(file, text)
  if (parsed.errors.length > 0) {
    throw new Error(`Cannot parse ${file}, so its comments cannot be told from code.`)
  }
  return parsed
}

/** Where each comment starts and ends. Parsed, because a glob in a string looks like a comment. */
export function commentSpans(text, file) {
  return text.includes('//') || text.includes('/*') ? parseSource(text, file).comments : []
}

/** `text` with each comment replaced by a space. */
export function stripComments(text, file) {
  return cutSpans(text, commentSpans(text, file))
}

/** Also without the text of templates and JSX, where a call is only shown. */
export function stripCommentsAndLiteralText(text, file) {
  const { comments, program } = parseSource(text, file)
  const spans = [...comments]
  const add = (node) => spans.push(node)
  const { Visitor } = getRolldownUtils()
  new Visitor({ TemplateElement: add, JSXText: add }).visit(program)
  return cutSpans(
    text,
    spans.sort((a, b) => a.start - b.start)
  )
}

/** `text` with a space for each span, given in the order they appear. */
export function cutSpans(text, spans) {
  let code = ''
  let copied = 0
  for (const { start, end } of spans) {
    code += `${text.slice(copied, start)} `
    copied = end
  }
  return code + text.slice(copied)
}
