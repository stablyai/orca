const isAsciiWhitespace = (code: number): boolean =>
  code === 9 || code === 10 || code === 12 || code === 13 || code === 32

/** Attributes in the text between a start tag's name and its closing bracket. */
export function parseHtmlAttributes(attributeText: string): Map<string, string> {
  const attributes = new Map<string, string>()
  const length = attributeText.length
  let index = 0

  // Single-pass scan stays linear on long unquoted runs while accepting adjacent attributes.
  while (index < length) {
    while (
      index < length &&
      (isAsciiWhitespace(attributeText.charCodeAt(index)) || attributeText[index] === '/')
    ) {
      index += 1
    }
    if (index >= length) {
      break
    }

    const nameStart = index
    // HTML reads a leading `=` as part of the name, so `=href` is not `href`.
    if (attributeText[index] === '=') {
      index += 1
    }
    while (index < length) {
      const code = attributeText.charCodeAt(index)
      if (isAsciiWhitespace(code) || code === 47 || code === 61 || code === 62) {
        break
      }
      index += 1
    }
    if (index === nameStart) {
      index += 1
      continue
    }
    const key = attributeText.slice(nameStart, index).toLowerCase()

    while (index < length && isAsciiWhitespace(attributeText.charCodeAt(index))) {
      index += 1
    }

    let value = ''
    if (index < length && attributeText[index] === '=') {
      index += 1
      while (index < length && isAsciiWhitespace(attributeText.charCodeAt(index))) {
        index += 1
      }
      if (index < length && (attributeText[index] === '"' || attributeText[index] === "'")) {
        const quote = attributeText[index]
        index += 1
        const valueStart = index
        const close = attributeText.indexOf(quote, index)
        // The caller's tag may have ended inside this value, so the full value is not known.
        if (close === -1) {
          break
        }
        value = attributeText.slice(valueStart, close)
        index = close + 1
      } else {
        const valueStart = index
        while (index < length) {
          const code = attributeText.charCodeAt(index)
          if (isAsciiWhitespace(code) || code === 62) {
            break
          }
          index += 1
        }
        value = attributeText.slice(valueStart, index)
      }
    }

    // HTML keeps the first of a repeated attribute.
    if (!attributes.has(key)) {
      attributes.set(key, value)
    }
  }

  return attributes
}
