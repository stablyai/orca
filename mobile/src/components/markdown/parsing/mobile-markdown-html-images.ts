import type { Image, Parent, RootContent } from 'mdast'
import { IMAGE_TOKEN_PREFIX } from './mobile-markdown-image-token'
import { attrValue, htmlImages } from './mobile-markdown-preview-html'

/** Icons and badges this small stay out, as before: GitHub draws them inline beside their text. */
const MIN_DRAWN_IMAGE_WIDTH = 33

const TAG = /<(\/?)([a-z][a-z0-9-]*)\b(?:[^<>"']|"[^"]*"|'[^']*')*>/gi
const VOID_TAGS = new Set(['img', 'br', 'hr', 'source', 'input', 'meta', 'link', 'wbr'])
/** Elements that only place an image; one inside anything else (a link, a heading, bold) keeps it. */
const IMAGE_WRAPPERS = new Set(['p', 'div', 'picture', 'center'])
/** Elements whose text shows as typed, so an `<img>` in one stays text in a document too. */
const LITERAL_TAGS = new Set(['code', 'pre', 'kbd', 'samp'])
const IMAGE_TOKEN = /\uE000ORCA_MD_IMAGE_(\d+)\uE000/g

type OpenElement = { tag: string; centered: boolean; end: number }
/** Where an `<img>` sits: inside only image wrappers, inside literal text, inside a centered
 *  element, and where its nearest enclosing `<a>` tag ends. */
type ImagePlace = { wrapped: boolean; literal: boolean; centered: boolean; linkEnd?: number }

/** For each `<img>` offset, where it sits. One pass, with running counts instead of a copy of the
 *  open elements per image, so deep nesting around many images stays linear. */
function imagePlaces(html: string, readAlign: boolean): Map<number, ImagePlace> {
  const open: OpenElement[] = []
  const counts = { unwrapped: 0, literal: 0, centered: 0 }
  const links: number[] = []
  const places = new Map<number, ImagePlace>()
  const count = (entry: OpenElement, by: number): void => {
    counts.unwrapped += IMAGE_WRAPPERS.has(entry.tag) ? 0 : by
    counts.literal += LITERAL_TAGS.has(entry.tag) ? by : 0
    counts.centered += entry.centered ? by : 0
  }
  for (const match of html.matchAll(TAG)) {
    const [tag, closing, name] = match
    const element = name!.toLowerCase()
    if (element === 'img') {
      const link = links.at(-1)
      places.set(match.index, {
        wrapped: counts.unwrapped === 0,
        literal: counts.literal > 0,
        centered: counts.centered > 0,
        linkEnd: link === undefined ? undefined : open[link]!.end
      })
    } else if (closing) {
      const at = open.findLastIndex((entry) => entry.tag === element)
      if (at !== -1) {
        open.splice(at).forEach((entry) => count(entry, -1))
        while ((links.at(-1) ?? -1) >= at) {
          links.pop()
        }
      }
    } else if (!VOID_TAGS.has(element)) {
      const centered =
        element === 'center' || (readAlign && attrValue(tag, 'align').toLowerCase() === 'center')
      const entry = { tag: element, centered, end: match.index + tag.length }
      if (element === 'a') {
        links.push(open.length)
      }
      open.push(entry)
      count(entry, 1)
    }
  }
  return places
}

/** A parser HTML node's HTML, comments out first so an `<img>` in one stays hidden: a document's
 *  with its images as tokens (`withImageTokens`), chat's split around its https images. */
export function htmlPieces(value: string, documentImages: Image[] | null): (string | Image)[] {
  const html = value.replace(/<!--(?:(?!-->)[\s\S])*(?:-->|$)/g, '')
  if (!/<img\b/i.test(html)) {
    return html.trim() ? [html] : []
  }
  return documentImages ? [withImageTokens(html, documentImages)] : withImagesSplitOut(html)
}

/** HTML cut around its https `<img>` tags: the HTML between them, and each image as a node that
 *  keeps its authored width. Icons, and images inside links, headings or text styles, stay in the
 *  HTML as before, so their element keeps its meaning. */
function withImagesSplitOut(html: string): (string | Image)[] {
  const pieces: (string | Image)[] = []
  const places = imagePlaces(html, false)
  let from = 0
  for (const image of htmlImages(html)) {
    if (isIcon(image) || !places.get(image.start)?.wrapped) {
      continue
    }
    pieces.push(html.slice(from, image.start), {
      type: 'image',
      url: image.src,
      alt: image.alt || null,
      ...(image.width ? { data: { width: image.width } } : {})
    })
    from = image.end
  }
  pieces.push(html.slice(from))
  return pieces.filter((piece) => typeof piece !== 'string' || piece.trim())
}

/** The `<img>` tag each document image came from, shown again if its token lands in code. */
const imageTags = new WeakMap<Image, string>()

function isIcon(image: { width?: number; height?: number }): boolean {
  return [image.width, image.height].some(
    (side) => side !== undefined && side < MIN_DRAWN_IMAGE_WIDTH
  )
}

/** An https image, or one relative to the document or, after one leading slash, to the repository
 *  root; network-path, cleartext, file and data sources stay their alt text, as before. */
function isDocumentImageSource(src: string): boolean {
  return /^https:\/\//i.test(src) || /^\/?[^\\/:?#\s](?: |[^\\/:?#\s])*(?:[\\/?#]|$)/.test(src)
}

/** A document's HTML with each `<img>` swapped for a token that stays put while the HTML around it
 *  becomes Markdown, so the image lands in its heading, link or paragraph. `images` collects them;
 *  icons stay their alt text, as in chat. */
function withImageTokens(html: string, images: Image[]): string {
  if (html.includes(IMAGE_TOKEN_PREFIX)) {
    return html
  }
  const places = imagePlaces(html, true)
  let out = ''
  let from = 0
  for (const image of htmlImages(html, isDocumentImageSource)) {
    const place = places.get(image.start)
    if (!place || place.literal || isIcon(image) || sharesLink(html, image, place.linkEnd)) {
      continue
    }
    out += `${html.slice(from, image.start)}${IMAGE_TOKEN_PREFIX}${images.length}\uE000`
    const node: Image = {
      type: 'image',
      url: image.src,
      alt: image.alt || null,
      data: { width: image.width, centered: place.centered }
    }
    imageTags.set(node, html.slice(image.start, image.end))
    images.push(node)
    from = image.end
  }
  return out + html.slice(from)
}

/** How far around an image its link is searched for other content; a link any longer holds more. */
const LINK_WINDOW = 4096

/** Whether the image's link holds more than it, like a contributor's avatar over their name:
 *  the link stays text, as before, rather than a picture with a label tucked inside. */
function sharesLink(
  html: string,
  image: { start: number; end: number },
  linkEnd: number | undefined
): boolean {
  if (linkEnd === undefined) {
    return false
  }
  const after = html.slice(image.end, image.end + LINK_WINDOW)
  const close = after.search(/<\/a\s*>/i)
  if (close === -1 || image.start - linkEnd > LINK_WINDOW) {
    return true
  }
  // A `<picture>` around the image only picks its source, and a break adds no text.
  const rest = `${html.slice(linkEnd, image.start)}${after.slice(0, close)}`
  return (
    rest.replace(/<\/?(?:picture|source|br)\b(?:[^<>"']|"[^"]*"|'[^']*')*>/gi, '').trim() !== ''
  )
}

/** A document's normalized HTML with the lines that hold an image token unindented: HTML
 *  indentation means nothing, but four spaces would make Markdown read the image as code. */
export function unindentImages(text: string): string {
  return text.includes(IMAGE_TOKEN_PREFIX)
    ? text.replace(/^[ \t]+(?=.*\uE000ORCA_MD_IMAGE_)/gm, '')
    : text
}

/** Nodes that draw images directly or inside a link. */
const DRAWN_IMAGE_PARENTS = new Set(['paragraph', 'heading', 'tableCell'])

/** `parent` with the images `withImageTokens` took out put back where their tokens landed. Where
 *  no image can draw (e.g. bold text) a relative one is its alt text, and in code an image
 *  is its tag, as before. */
export function restoreImageTokens<T extends Parent>(
  parent: T,
  images: readonly Image[] | null,
  drawn = false
): T {
  if (!images?.length) {
    return parent
  }
  parent.children = parent.children.flatMap((child): RootContent[] => {
    if (child.type === 'text') {
      const nodes: RootContent[] = []
      let from = 0
      for (const match of child.value.matchAll(IMAGE_TOKEN)) {
        const image = images[Number(match[1])]
        nodes.push({ type: 'text', value: child.value.slice(from, match.index) })
        // An https one keeps its image node, which inline text draws as a link, as chat's does.
        const keep = image && (drawn || /^https:\/\//i.test(image.url))
        nodes.push(keep ? image : { type: 'text', value: image?.alt ?? '' })
        from = match.index + match[0].length
      }
      nodes.push({ type: 'text', value: child.value.slice(from) })
      return from === 0 ? [child] : nodes.filter((node) => node.type !== 'text' || node.value)
    }
    if ('children' in child) {
      const inDrawn = DRAWN_IMAGE_PARENTS.has(child.type) || (drawn && child.type === 'link')
      restoreImageTokens(child, images, inDrawn)
    } else if ('value' in child) {
      child.value = child.value.replace(IMAGE_TOKEN, (token, index) => {
        const image = images[Number(index)]
        return image ? (imageTags.get(image) ?? token) : token
      })
    }
    return [child]
  })
  return parent
}
