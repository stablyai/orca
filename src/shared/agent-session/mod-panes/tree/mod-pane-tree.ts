import { isPlainRecord } from '../../../validation/plain-record'
// A mod pane's tree is plugin-authored: this is the one place its wire form becomes what the panel
// draws. Only known elements and props survive, colors become theme tones, links keep http(s), and
// an SVG becomes an image data URL; nothing reaches the DOM as markup or as a raw style.
import type { ModPaneNode, ModPanePress } from './mod-pane-tree-model'
import {
  MAX_DEPTH,
  readInlines,
  readLink,
  readWireNode,
  type Budget
} from './mod-pane-tree-inlines'
import {
  PLAIN_STYLE,
  finite,
  oneOf,
  readBoxLayout,
  readCells,
  readTextStyle,
  text
} from './mod-pane-tree-props'
import { modPanePngDataUrl, modPaneSvgDataUrl } from './mod-pane-picture'

const MAX_NODES = 4000

function readPress(value: unknown): ModPanePress | null {
  if (
    !isPlainRecord(value) ||
    typeof value.plugin !== 'string' ||
    !Number.isInteger(value.handle)
  ) {
    return null
  }
  const handle = Number(value.handle)
  return { plugin: value.plugin, handle }
}

function withKey(press: ModPanePress | null, key: string | null): ModPanePress | null {
  return press && key !== null ? { ...press, key } : press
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
  const node = readWireNode(value, budget.client)
  if (!node) {
    return null
  }
  const { props } = node
  const key = text(props.key)
  switch (node.type) {
    case 'Box': {
      const hidden = props.display === 'none'
      const onHover = hidden && isPlainRecord(props.hover) && props.hover.display === 'flex'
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
            const optionValue = isPlainRecord(option) ? text(option.value) : null
            return optionValue === null || !isPlainRecord(option)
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
    case 'Client': {
      const plugin = isPlainRecord(node.client) ? text(node.client.plugin) : null
      const module = text(props.module)
      const { width, height, grow } = readBoxLayout(props)
      return key === null || plugin === null || module === null || budget.client !== null
        ? { id, kind: 'unsupported', element: node.type }
        : { id, kind: 'client', key, plugin, module, props: props.props, width, height, grow }
    }
    // `Shader`, `Raster` and anything newer: say so, not leave a hole.
    default:
      return { id, kind: 'unsupported', element: node.type }
  }
}

/** What the panel draws for a pane's wire tree; null when nothing in it can be drawn. A keyed
 *  root takes its key, so another field drawn at the root starts afresh. */
export function readModPaneTree(tree: unknown): ModPaneNode | null {
  return readRoot(tree, { engine: false })
}

/** The same for a chat site, whose tree may hold Orca's own drawing. */
export function readModSiteTree(tree: unknown): ModPaneNode | null {
  return readRoot(tree, { engine: true })
}

/** What a mini-app of `plugin` drew, whose presses name handles in its own frame. */
export function readModClientTree(tree: unknown, plugin: string): ModPaneNode | null {
  return readRoot(tree, { engine: false, client: plugin })
}

function readRoot(
  tree: unknown,
  { engine, client = null }: { engine: boolean; client?: string | null }
): ModPaneNode | null {
  const key = text(readWireNode(tree)?.props.key)
  return readNode(tree, 0, { nodes: MAX_NODES, engine, client }, key === null ? '0' : `0/${key}`)
}
