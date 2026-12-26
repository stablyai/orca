type TextNode = { type: string; value?: string; children?: readonly TextNode[] }

/** The words a link's Markdown gives it. */
export function linkText(node: TextNode | undefined): string {
  return node?.value ?? node?.children?.map(linkText).join('') ?? ''
}

const MAX_NAME = 48

/** A name short enough to sit in a sentence; the card has it whole. */
export function shortName(name: string): string {
  const characters = [...name]
  return characters.length > MAX_NAME
    ? `${characters
        .slice(0, MAX_NAME - 1)
        .join('')
        .trimEnd()}…`
    : name
}
