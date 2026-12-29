import { EmulatorError } from '../emulator-errors'
import { normalizeFrame, type NormalizedAxFrame } from '../serve-sim-ax-normalization'
import type { DeviceScreenSize } from './android-input-mapping'

export type AndroidAxBounds = { left: number; top: number; right: number; bottom: number }

export type AndroidAxNode = {
  className?: string
  text?: string
  resourceId?: string
  contentDesc?: string
  packageName?: string
  clickable?: boolean
  enabled?: boolean
  focused?: boolean
  bounds?: AndroidAxBounds
  /** `bounds` as 0..1 of the screen, the coordinates tap and gesture take. */
  frame?: NormalizedAxFrame
  children: AndroidAxNode[]
}

type RawElement = { tag: string; attributes: Record<string, string>; children: RawElement[] }

// Bounds may be negative for off-screen elements.
export function parseAndroidBounds(value: string): AndroidAxBounds | null {
  const match = value.trim().match(/^\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]$/)
  if (!match) {
    return null
  }
  return {
    left: Number(match[1]),
    top: Number(match[2]),
    right: Number(match[3]),
    bottom: Number(match[4])
  }
}

/** Return a synthetic root containing the top-level Android nodes; `naturalSize` adds their frames. */
export function parseUiAutomatorXml(
  xml: string,
  naturalSize?: DeviceScreenSize | null
): AndroidAxNode {
  if (xml.trim() === '') {
    throw new EmulatorError('emulator_error', 'Cannot parse empty uiautomator XML')
  }
  let root: RawElement
  try {
    root = parseDocument(xml)
  } catch (error) {
    if (error instanceof EmulatorError) {
      throw error
    }
    throw new EmulatorError(
      'emulator_error',
      `Failed to parse uiautomator XML: ${(error as Error).message}`
    )
  }
  const topLevel =
    root.tag === 'node' ? [root] : root.children.filter((child) => child.tag === 'node')
  const screen = naturalSize ? rotatedScreen(naturalSize, root.attributes['rotation']) : null
  return { children: topLevel.map((node) => mapNode(node, screen)) }
}

// Bounds follow the current rotation, while `wm size` always reports the natural orientation.
function rotatedScreen(size: DeviceScreenSize, rotation: string | undefined): NormalizedAxFrame {
  const sideways = rotation === '1' || rotation === '3'
  return {
    x: 0,
    y: 0,
    width: sideways ? size.height : size.width,
    height: sideways ? size.width : size.height
  }
}

function mapNode(raw: RawElement, screen: NormalizedAxFrame | null): AndroidAxNode {
  const attrs = raw.attributes
  const node: AndroidAxNode = {
    children: raw.children
      .filter((child) => child.tag === 'node')
      .map((child) => mapNode(child, screen))
  }
  setString(node, 'className', attrs['class'])
  setString(node, 'text', attrs['text'])
  setString(node, 'resourceId', attrs['resource-id'])
  setString(node, 'contentDesc', attrs['content-desc'])
  setString(node, 'packageName', attrs['package'])
  setBool(node, 'clickable', attrs['clickable'])
  setBool(node, 'enabled', attrs['enabled'])
  setBool(node, 'focused', attrs['focused'])
  const bounds = attrs['bounds'] === undefined ? null : parseAndroidBounds(attrs['bounds'])
  if (bounds) {
    node.bounds = bounds
    if (screen) {
      const { left, top, right, bottom } = bounds
      node.frame = normalizeFrame(
        { x: left, y: top, width: right - left, height: bottom - top },
        screen
      )
    }
  }
  return node
}

function setString(
  node: AndroidAxNode,
  key: 'className' | 'text' | 'resourceId' | 'contentDesc' | 'packageName',
  value: string | undefined
): void {
  if (value !== undefined && value !== '') {
    node[key] = value
  }
}

function setBool(
  node: AndroidAxNode,
  key: 'clickable' | 'enabled' | 'focused',
  value: string | undefined
): void {
  if (value === 'true') {
    node[key] = true
  } else if (value === 'false') {
    node[key] = false
  }
}

function parseDocument(xml: string): RawElement {
  let i = 0
  const n = xml.length

  const fail = (message: string): never => {
    throw new EmulatorError('emulator_error', `${message} at offset ${i}`)
  }
  const isWs = (c: string): boolean => c === ' ' || c === '\t' || c === '\n' || c === '\r'
  const skipWs = (): void => {
    while (i < n && isWs(xml[i])) {
      i++
    }
  }
  const startsWith = (token: string): boolean => xml.startsWith(token, i)
  const skipDelimited = (open: string, close: string, label: string): void => {
    const end = xml.indexOf(close, i + open.length)
    if (end === -1) {
      fail(`Unterminated ${label}`)
    }
    i = end + close.length
  }
  const readName = (): string => {
    const start = i
    while (i < n) {
      const c = xml[i]
      if (isWs(c) || c === '=' || c === '/' || c === '>' || c === '<' || c === '"' || c === "'") {
        break
      }
      i++
    }
    return xml.slice(start, i)
  }

  const skipProlog = (): void => {
    for (;;) {
      skipWs()
      if (i >= n) {
        return
      }
      if (startsWith('<?')) {
        skipDelimited('<?', '?>', 'processing instruction')
      } else if (startsWith('<!--')) {
        skipDelimited('<!--', '-->', 'comment')
      } else if (startsWith('<!')) {
        skipDelimited('<!', '>', 'declaration')
      } else {
        return
      }
    }
  }

  const parseElement = (): RawElement => {
    if (xml[i] !== '<') {
      fail('Expected element start')
    }
    i++
    const tag = readName()
    if (tag === '') {
      fail('Expected tag name')
    }
    const attributes: Record<string, string> = {}
    for (;;) {
      skipWs()
      if (i >= n) {
        fail('Unterminated start tag')
      }
      if (xml[i] === '/') {
        if (xml[i + 1] !== '>') {
          fail('Malformed self-closing tag')
        }
        i += 2
        return { tag, attributes, children: [] }
      }
      if (xml[i] === '>') {
        i++
        break
      }
      const name = readName()
      if (name === '') {
        fail('Expected attribute name')
      }
      skipWs()
      if (xml[i] !== '=') {
        fail("Expected '=' after attribute name")
      }
      i++
      skipWs()
      const quote = xml[i]
      if (quote !== '"' && quote !== "'") {
        fail('Expected quoted attribute value')
      }
      i++
      const start = i
      while (i < n && xml[i] !== quote) {
        i++
      }
      if (i >= n) {
        fail('Unterminated attribute value')
      }
      attributes[name] = decodeEntities(xml.slice(start, i))
      i++
    }
    return parseChildren(tag, attributes)
  }

  const parseChildren = (tag: string, attributes: Record<string, string>): RawElement => {
    const children: RawElement[] = []
    for (;;) {
      if (i >= n) {
        fail(`Unterminated element <${tag}>`)
      }
      if (xml[i] !== '<') {
        // Text between elements carries no accessibility-node data.
        while (i < n && xml[i] !== '<') {
          i++
        }
        continue
      }
      if (startsWith('</')) {
        i += 2
        const closeName = readName()
        skipWs()
        if (xml[i] !== '>') {
          fail('Malformed end tag')
        }
        i++
        if (closeName !== tag) {
          fail(`Mismatched end tag </${closeName}> for <${tag}>`)
        }
        return { tag, attributes, children }
      }
      if (startsWith('<!--')) {
        skipDelimited('<!--', '-->', 'comment')
      } else if (startsWith('<![CDATA[')) {
        skipDelimited('<![CDATA[', ']]>', 'CDATA section')
      } else if (startsWith('<?')) {
        skipDelimited('<?', '?>', 'processing instruction')
      } else {
        children.push(parseElement())
      }
    }
  }

  skipProlog()
  if (i >= n || xml[i] !== '<') {
    fail('No root element found')
  }
  return parseElement()
}

function decodeEntities(value: string): string {
  if (!value.includes('&')) {
    return value
  }
  return value.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (match, body: string) => {
    switch (body) {
      case 'amp':
        return '&'
      case 'lt':
        return '<'
      case 'gt':
        return '>'
      case 'quot':
        return '"'
      case 'apos':
        return "'"
      default: {
        const code =
          body[1] === 'x' ? Number.parseInt(body.slice(2), 16) : Number.parseInt(body.slice(1), 10)
        return Number.isNaN(code) ? match : String.fromCodePoint(code)
      }
    }
  })
}
