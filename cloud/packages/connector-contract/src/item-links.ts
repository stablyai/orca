// An agent points at a piece of its tracked work with a Markdown link to `item:<number>`. The machine
// and the connector each decide what becomes of those links before text goes out, on the same
// CommonMark tree, so code, images and escaped brackets are never touched. Mirrored on the machine in
// src/shared/bots/bot-item-references.ts; both read test-fixtures/item-links.json.

/** Listed by a cloud that signs item links into Open in Orca links, and by a machine that sends
 *  only the ones it can open. Kept out of CONNECTOR_CLOUD_FEATURES: only the code that signs lists it. */
export const ITEM_LINKS_FEATURE = 'answers.itemLinks'

/** The CommonMark tree (mdast) as a parser gives it, only as far as this reads it. */
export type ItemLinkTreeNode = {
  type: string
  url?: string
  position?: { start: { offset?: number }; end: { offset?: number } }
  children?: ItemLinkTreeNode[]
}

/** What becomes of one item link: kept as written, pointed at `url`, or its words alone. */
export type ItemLinkFate = { keep: true } | { url: string } | { words: true }

/** A cheap check before parsing: text without this holds no item link, whatever its destination's form. */
export const mayHoldItemLinks = (text: string): boolean => text.includes('item:')

const ITEM_TARGET = /^item:([1-9]\d{0,9})$/

type ItemLink = { start: number; end: number; number: number; label: string }

function itemLinksIn(text: string, node: ItemLinkTreeNode, found: ItemLink[]): ItemLink[] {
  const number = node.type === 'link' ? ITEM_TARGET.exec(node.url ?? '')?.[1] : undefined
  const start = node.position?.start.offset
  const end = node.position?.end.offset
  // Only an inline link written [words](item:<n>): never an autolink or a reference's definition.
  if (number !== undefined && start !== undefined && end !== undefined && text[start] === '[') {
    const children = node.children ?? []
    const from = children[0]?.position?.start.offset
    const to = children.at(-1)?.position?.end.offset
    const label = from === undefined || to === undefined ? '' : text.slice(from, to)
    found.push({ start, end, number: Number(number), label: label.replace(/\s*\r?\n\s*/g, ' ') })
    return found
  }
  for (const child of node.children ?? []) {
    itemLinksIn(text, child, found)
  }
  return found
}

/** The item numbers `text`'s links name, in order. `root`: `text` parsed as CommonMark. */
export function itemLinkNumbers(text: string, root: ItemLinkTreeNode): number[] {
  return itemLinksIn(text, root, []).map((link) => link.number)
}

/** `text` with each item link as `fate` decides; everything else exactly as written. */
export function rewriteItemLinks(
  text: string,
  root: ItemLinkTreeNode,
  fate: (number: number) => ItemLinkFate
): string {
  let out = text
  const links = itemLinksIn(text, root, [])
  // From the end, so each splice leaves the offsets before it as parsed.
  for (let index = links.length - 1; index >= 0; index--) {
    const link = links[index]!
    const decided = fate(link.number)
    if ('keep' in decided) {
      continue
    }
    const written = 'url' in decided ? `[${link.label}](${decided.url})` : link.label
    out = out.slice(0, link.start) + written + out.slice(link.end)
  }
  return out
}
