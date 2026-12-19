// A mod pane's tree is plugin-authored: this is the one place its wire form becomes what the panel
// draws. Only known elements and props survive, colors become theme tones, links keep http(s), and
// an SVG becomes an image data URL; nothing reaches the DOM as markup or as a raw style.
import type { ModPaneInline, ModPaneNode, ModPanePress } from './mod-pane-tree-model'
import {
  PLAIN_STYLE,
  finite,
  isRecord,
  oneOf,
  readBoxLayout,
  readCells,
  readTextStyle,
  text
} from './mod-pane-tree-props'
import { modPanePngDataUrl, modPaneSvgDataUrl } from './mod-pane-picture'

const MAX_DEPTH = 32
const MAX_NODES = 4000
type Budget = { nodes: number; engine: boolean }
type WireNode = {
  type: string
  props: Record<string, unknown>
  children: unknown[]
  press: unknown
}

function readWireNode(value: unknown): WireNode | null {
  if (!isRecord(value) || typeof value.type !== 'string') {
    return null
  }
  return {
    type: value.type,
    props: isRecord(value.props) ? value.props : {},
    children: Array.isArray(value.children) ? value.children : [],
    press: value.press
  }
}

function readPress(value: unknown): ModPanePress | null {
  if (!isRecord(value) || typeof value.plugin !== 'string' || !Number.isInteger(value.handle)) {
    return null
  }
  const handle = Number(value.handle)
  return { plugin: value.plugin, handle }
}

function withKey(press: ModPanePress | null, key: string | null): ModPanePress | null {
  return press && key !== null ? { ...press, key } : press
}

/** Only http(s) addresses are opened; anything else (javascript:, file:, data:) draws as text. */
export function modPaneLinkHref(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 2048 || !URL.canParse(value)) {
    return null
  }
  const { protocol } = new URL(value)
  return protocol === 'https:' || protocol === 'http:' ? value : null
}

/** What a pane's Markdown keeps of an address: an http(s) link, and no file, relative or image
 *  address the chat's own replies may use. */
export function modPaneMarkdownUrlTransform(value: string, key: string): string {
  return key === 'href' ? (modPaneLinkHref(value) ?? '') : ''
}

function readInlines(
  children: unknown[],
  depth: number,
  budget: Budget,
  parentId: string
): ModPaneInline[] {
  const inlines: ModPaneInline[] = []
  for (const [index, child] of children.entries()) {
    if (budget.nodes <= 0 || depth > MAX_DEPTH) {
      break
    }
    budget.nodes -= 1
    const id = `${parentId}.${index}`
    if (typeof child === 'string' || typeof child === 'number') {
      inlines.push({ id, kind: 'string', text: String(child) })
      continue
    }
    const node = readWireNode(child)
    if (node?.type === 'Text') {
      inlines.push({
        id,
        kind: 'text',
        style: readTextStyle(node.props),
        children: readInlines(node.children, depth + 1, budget, id)
      })
    } else if (node?.type === 'Link') {
      inlines.push(readLink(node, depth, budget, id))
    }
  }
  return inlines
}

function readLink(node: WireNode, depth: number, budget: Budget, id: string): ModPaneInline {
  const href = text(node.props.href)
  const children = readInlines(node.children, depth + 1, budget, id)
  const label = text(node.props.label) ?? href ?? ''
  return {
    id,
    kind: 'link',
    href: modPaneLinkHref(href),
    children: children.length > 0 ? children : [{ id: `${id}.0`, kind: 'string', text: label }]
  }
}

// A keyed child is found again by its key after a redraw; two siblings sharing one keep their place.
function readChildren(
  children: unknown[],
  depth: number,
  budget: Budget,
  parentId: string
): ModPaneNode[] {
  const keyed = new Set<string>()
  return children.flatMap((child, index) => {
    // Decided before the children are read, so a keyed row's own fields keep theirs when it moves.
    const key = text(readWireNode(child)?.props.key)
    const keyedId = key === null ? null : `${parentId}/${key}`
    const id = keyedId === null || keyed.has(keyedId) ? `${parentId}.${index}` : keyedId
    if (keyedId !== null) {
      keyed.add(keyedId)
    }
    return readNode(child, depth, budget, id) ?? []
  })
}

const CARD_ELEMENTS: ReadonlySet<string> = new Set(['Box', 'Svg', 'Image'])

function readHotkey(value: unknown): string | null {
  return typeof value === 'string' && /^[!-@[-~]$/.test(value) ? value : null
}

function readNode(value: unknown, depth: number, budget: Budget, id: string): ModPaneNode | null {
  if (budget.nodes <= 0 || depth > MAX_DEPTH) {
    return null
  }
  budget.nodes -= 1
  if (typeof value === 'string' || typeof value === 'number') {
    return {
      id,
      kind: 'text',
      key: null,
      style: PLAIN_STYLE,
      children: [{ id: `${id}.0`, kind: 'string', text: String(value) }]
    }
  }
  const node = readWireNode(value)
  if (!node) {
    return null
  }
  const { props } = node
  const key = text(props.key)
  switch (node.type) {
    case 'Box': {
      const hidden = props.display === 'none'
      const onHover = hidden && isRecord(props.hover) && props.hover.display === 'flex'
      return hidden && !onHover
        ? null
        : {
            id,
            kind: 'box',
            key,
            layout: readBoxLayout(props),
            onHover,
            children: readChildren(node.children, depth + 1, budget, id)
          }
    }
    case 'Text':
      return {
        id,
        kind: 'text',
        key,
        style: readTextStyle(props),
        children: readInlines(node.children, depth + 1, budget, id)
      }
    case 'Link':
      return {
        id,
        kind: 'text',
        key,
        style: PLAIN_STYLE,
        children: [readLink(node, depth, budget, `${id}.0`)]
      }
    case 'Button': {
      const label = text(props.label)
      const role = props.role === 'dismiss' ? 'dismiss' : null
      const drawsCard =
        label === null &&
        node.children.some((child) => CARD_ELEMENTS.has(readWireNode(child)?.type ?? ''))
      return {
        id,
        kind: 'button',
        key,
        label:
          label !== null
            ? [{ id: `${id}.0`, kind: 'string', text: label }]
            : drawsCard
              ? []
              : readInlines(node.children, depth + 1, budget, id),
        card: drawsCard ? readChildren(node.children, depth + 1, budget, id) : null,
        hotkey: readHotkey(props.hotkey),
        variant:
          role ??
          (props.plain === true
            ? 'plain'
            : (oneOf(props.variant, ['primary', 'secondary'] as const) ?? 'default')),
        dim: props.dimColor === true,
        press: withKey(readPress(node.press), key)
      }
    }
    case 'Markdown': {
      const markdown = text(props.text)
      return markdown === null
        ? null
        : { id, kind: 'markdown', key, text: markdown, dim: props.dimColor === true }
    }
    case 'Input':
      return key === null
        ? null
        : {
            id,
            kind: 'input',
            key,
            label: text(props.label),
            placeholder: text(props.placeholder),
            value: text(props.value) ?? '',
            submitLabel: text(props.submitLabel),
            rows: Math.floor(finite(props.rows, 1, 40) ?? 1),
            press: withKey(readPress(node.press), key)
          }
    case 'Select': {
      const options = Array.isArray(props.options)
        ? props.options.flatMap((option) => {
            const optionValue = isRecord(option) ? text(option.value) : null
            return optionValue === null || !isRecord(option)
              ? []
              : [{ value: optionValue, label: text(option.label) ?? optionValue }]
          })
        : []
      return key === null || options.length === 0
        ? null
        : {
            id,
            kind: 'select',
            key,
            label: text(props.label),
            options,
            value: text(props.value),
            press: withKey(readPress(node.press), key)
          }
    }
    case 'Progress': {
      const label = text(props.label)
      const max = finite(props.max, -Infinity, Infinity) ?? 1
      const progress = finite(props.value, -Infinity, Infinity)
      return label === null || !label.trim()
        ? null
        : {
            id,
            kind: 'progress',
            key,
            label,
            fraction:
              progress === null || max <= 0 ? null : Math.min(1, Math.max(0, progress / max)),
            valueText: text(props.valueText)
          }
    }
    case 'Code': {
      const source = text(props.source)
      return source === null ? null : { id, kind: 'code', key, source }
    }
    case 'Svg': {
      const source = text(props.source)
      const src = source === null ? null : modPaneSvgDataUrl(source)
      return src === null
        ? null
        : {
            id,
            kind: 'svg',
            key,
            src,
            interactive: props.isInteractive === true ? source : null,
            alt: text(props.alt) ?? '',
            width: finite(props.width, 1, 4096),
            height: finite(props.height, 1, 4096)
          }
    }
    case 'Image': {
      const src = modPanePngDataUrl(props.source)
      const alt = text(props.alt) ?? ''
      const style = { ...PLAIN_STYLE, color: { tone: 'faint' as const } }
      return src === null
        ? { id, kind: 'text', key, style, children: [{ id: `${id}.0`, kind: 'string', text: alt }] }
        : { id, kind: 'image', key, src, alt, ...readCells(props) }
    }
    case 'engine': {
      // Orca's own drawing goes in once: a second copy would mount the same row twice.
      const place = budget.engine
      budget.engine = false
      return place ? { id, kind: 'engine' } : null
    }
    // `Client`, `Shader`, `Raster` and anything newer: say so, not leave a hole.
    default:
      return { id, kind: 'unsupported', element: node.type }
  }
}

/** What the panel draws for a pane's wire tree; null when nothing in it can be drawn. A keyed
 *  root takes its key, so another field drawn at the root starts afresh. */
export function readModPaneTree(tree: unknown): ModPaneNode | null {
  return readRoot(tree, false)
}

/** The same for a chat site, whose tree may hold Orca's own drawing. */
export function readModSiteTree(tree: unknown): ModPaneNode | null {
  return readRoot(tree, true)
}

function readRoot(tree: unknown, engine: boolean): ModPaneNode | null {
  const key = text(readWireNode(tree)?.props.key)
  return readNode(tree, 0, { nodes: MAX_NODES, engine }, key === null ? '0' : `0/${key}`)
}
