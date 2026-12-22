// This decides when to stop reading. Only the worker parses the bounded body for metadata.
export function createHeadCutoff(xhtml: boolean): (chunk: Buffer) => boolean {
  const marker =
    /<!---?>|<!--(?=[\s\S]{2})|<!(?!--)(?=[\s\S]{2})|<\?|<\/(?=[^a-z])|<\/?[a-z][^\t\n\f\r />]{0,7}(?=[\t\n\f\r />])|<\/?[a-z][^\t\n\f\r />]{8}/gi
  const tagEnd = /["'>=]|[^\t\n\f\r "'=>]+/g
  const literalEnd = /--!?>|<\/(?:script|style|title|textarea)(?=[\t\n\f\r />])/gi
  let tail = ''
  let literal = ''
  let inTag = false
  let declaration: RegExp | undefined
  let quote: RegExp | undefined
  let afterEquals = false
  let slash = false
  let closingHead = false
  let remaining = 4096
  return (chunk) => {
    const text = tail + chunk.toString('latin1')
    let consumed = 0
    while (remaining > 0) {
      const next = declaration ?? quote ?? (inTag ? tagEnd : literal ? literalEnd : marker)
      next.lastIndex = consumed
      const match = next.exec(text)
      if (!match) {
        break
      }
      remaining--
      consumed = next.lastIndex
      const token = inTag ? match[0] : match[0].toLowerCase()
      if (declaration) {
        declaration = undefined
      } else if (inTag) {
        if (quote) {
          quote = undefined
        } else if (afterEquals && (token === '"' || token === "'")) {
          quote = token === '"' ? /"/g : /'/g
        } else if (token === '>') {
          if (closingHead) {
            return true
          }
          if (xhtml && (consumed > 1 ? text[consumed - 2] === '/' : slash)) {
            literal = ''
          }
          inTag = false
        }
        afterEquals = token === '='
      } else if (literal) {
        if (token === literal || (literal === '-->' && token === '--!>')) {
          inTag = literal !== '-->'
          literal = ''
        }
      } else if (token === '<!--') {
        literal = '-->'
      } else if (token === '<!' || token === '<?' || token === '</') {
        declaration = xhtml && token === '<?' ? /\?>/g : />/g
      } else if (token.startsWith('<') && token[1] !== '!') {
        inTag = true
        closingHead = token === '</head'
        if (/^<(script|style|title|textarea)$/.test(token)) {
          literal = `</${token.slice(1)}`
        }
      }
    }
    slash = text.endsWith('/')
    // A page with thousands of tags gets the previous fast cutoff and the same byte limit.
    tail = text.slice(Math.max(remaining ? consumed : 0, text.length - 11))
    return !remaining && /<\/head\s*>/i.test(text)
  }
}
