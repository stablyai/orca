// Names start after whitespace so a long unquoted run cannot backtrack from every offset.
const ATTRIBUTE = /(?:^|\s)([^\s"'<>/=]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g

/** Attributes in the text between a start tag's name and its closing bracket. */
export function parseHtmlAttributes(attributeText: string): Map<string, string> {
  const attributes = new Map<string, string>()
  for (let match = ATTRIBUTE.exec(attributeText); match; match = ATTRIBUTE.exec(attributeText)) {
    const [, name, double, single, bare] = match
    const key = name.toLowerCase()
    // HTML keeps the first of a repeated attribute.
    if (!attributes.has(key)) {
      attributes.set(key, double ?? single ?? bare ?? '')
    }
  }
  return attributes
}
