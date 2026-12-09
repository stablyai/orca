export type HtmlAttributeQuote = '"' | "'" | null

// Only these change a parser-constrained value when parsed, so values without them skip the template parse.
const HTML_PARSE_SENSITIVE_CHARACTERS = /[&<\r\0]/

export function decodeHtmlTextCharacterReferences(value: string): string {
  if (!HTML_PARSE_SENSITIVE_CHARACTERS.test(value)) {
    return value
  }
  // An inert template decodes entities without executing scripts or loading resources.
  const template = document.createElement('template')
  template.innerHTML = value
  return template.content.textContent ?? ''
}

export function decodeHtmlAttributeCharacterReferences(
  value: string,
  quote: HtmlAttributeQuote
): string {
  if (!HTML_PARSE_SENSITIVE_CHARACTERS.test(value)) {
    return value
  }
  // The inert template uses a parser-constrained value and the caller’s quote, preventing attribute injection.
  const template = document.createElement('template')
  const delimiter = quote ?? ''
  template.innerHTML = `<span data-orca-value=${delimiter}${value}${delimiter}></span>`
  const element = template.content.firstElementChild
  return element?.getAttribute('data-orca-value') ?? ''
}
