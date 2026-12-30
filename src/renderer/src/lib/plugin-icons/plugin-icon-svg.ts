const SVG_NS = 'http://www.w3.org/2000/svg'

// Static shapes, text, paint servers and clipping only; anything else is removed with its subtree.
const ALLOWED_ELEMENTS = new Set([
  'svg',
  'g',
  'path',
  'circle',
  'ellipse',
  'rect',
  'line',
  'polyline',
  'polygon',
  'text',
  'tspan',
  'title',
  'desc',
  'defs',
  'clipPath',
  'mask',
  'linearGradient',
  'radialGradient',
  'stop'
])

const ALLOWED_ATTRIBUTES = new Set([
  'id',
  'viewBox',
  'width',
  'height',
  'preserveAspectRatio',
  'version',
  'd',
  'x',
  'y',
  'dx',
  'dy',
  'rotate',
  'textLength',
  'lengthAdjust',
  'x1',
  'y1',
  'x2',
  'y2',
  'cx',
  'cy',
  'r',
  'rx',
  'ry',
  'fx',
  'fy',
  'fr',
  'points',
  'transform',
  'fill',
  'fill-rule',
  'fill-opacity',
  'stroke',
  'stroke-width',
  'stroke-linecap',
  'stroke-linejoin',
  'stroke-miterlimit',
  'stroke-dasharray',
  'stroke-dashoffset',
  'stroke-opacity',
  'opacity',
  'color',
  'clip-path',
  'clip-rule',
  'mask',
  'offset',
  'stop-color',
  'stop-opacity',
  'gradientUnits',
  'gradientTransform',
  'spreadMethod',
  'clipPathUnits',
  'maskUnits',
  'maskContentUnits',
  'font-family',
  'font-size',
  'font-style',
  'font-variant',
  'font-weight',
  'font-stretch',
  'letter-spacing',
  'word-spacing',
  'text-anchor',
  'dominant-baseline',
  'alignment-baseline',
  'baseline-shift',
  'text-decoration',
  'text-rendering',
  'writing-mode',
  'direction',
  'unicode-bidi',
  'vector-effect',
  'shape-rendering',
  'style'
])

const PAINT_ATTRIBUTES = ['fill', 'stroke', 'stop-color', 'color']

// Why: a url() may only name a fragment in the same icon (a gradient, clip path or mask).
function isSafeAttributeValue(value: string): boolean {
  const urls = value.match(/url\s*\(([^)]*)\)/gi) ?? []
  return (
    !/javascript:|expression\s*\(|[<>]/i.test(value) &&
    urls.every((url) => /^url\(\s*#[A-Za-z_][\w.-]*\s*\)$/i.test(url))
  )
}

const SHAPES = new Set([
  'path',
  'rect',
  'circle',
  'ellipse',
  'polygon',
  'polyline',
  'text',
  'tspan',
  'use'
])

const DRAWABLE_ELEMENTS = new Set([
  'path',
  'rect',
  'circle',
  'ellipse',
  'line',
  'polyline',
  'polygon',
  'text',
  'tspan'
])

const TEXT_NODE = 3
const CDATA_SECTION_NODE = 4

const NON_RENDERED_CONTAINERS =
  'defs, clipPath, mask, symbol, title, desc, linearGradient, radialGradient'

function hasDirectText(element: Element): boolean {
  return Array.from(element.childNodes).some(
    (node) =>
      (node.nodeType === TEXT_NODE || node.nodeType === CDATA_SECTION_NODE) &&
      (node.nodeValue ?? '').trim().length > 0
  )
}

function declaredFill(element: Element): string | null {
  const style = element.getAttribute('style')?.match(/(?:^|;)\s*fill\s*:\s*([^;]+)/i)?.[1]
  return style ?? element.getAttribute('fill')
}

function hasTextDecoration(element: Element): boolean {
  const style = element
    .getAttribute('style')
    ?.match(/(?:^|;)\s*text-decoration\s*:\s*([^;]+)/i)?.[1]
  const value = (style ?? element.getAttribute('text-decoration'))?.trim().toLowerCase()
  return Boolean(value && value !== 'none')
}

function hasRenderedText(element: Element): boolean {
  if (hasDirectText(element)) {
    return true
  }
  return Array.from(element.getElementsByTagName('*')).some(
    (descendant) =>
      (descendant.localName === 'text' || descendant.localName === 'tspan') &&
      !descendant.closest(NON_RENDERED_CONTAINERS) &&
      hasDirectText(descendant)
  )
}

/** Whether any painted shape falls back to SVG's default black fill. */
function hasDefaultFill(root: Element): boolean {
  return Array.from(root.getElementsByTagName('*')).some((element) => {
    if (!SHAPES.has(element.localName) || element.closest(NON_RENDERED_CONTAINERS)) {
      return false
    }
    if (
      (element.localName === 'text' || element.localName === 'tspan') &&
      !hasDirectText(element) &&
      !(hasTextDecoration(element) && hasRenderedText(element))
    ) {
      return false
    }
    for (let node: Element | null = element; node; node = node.parentElement) {
      if (declaredFill(node) !== null) {
        return false
      }
    }
    return true
  })
}

/** Whether the sanitized SVG still contains any element that paints outside definitions. */
function hasDrawableContent(root: Element): boolean {
  return Array.from(root.getElementsByTagName('*')).some((element) => {
    if (!DRAWABLE_ELEMENTS.has(element.localName) || element.closest(NON_RENDERED_CONTAINERS)) {
      return false
    }
    if (element.localName === 'text' || element.localName === 'tspan') {
      return hasDirectText(element)
    }
    return true
  })
}

export type SanitizedPluginIcon = {
  svg: string
  /** Drawn with only currentColor, so it can take the surrounding text color as a mask. */
  monochrome: boolean
}

/** Parses an SVG with the browser's XML parser and keeps only allowlisted elements and
 *  un-namespaced attributes; returns null when the document is not a single drawable SVG. */
export function sanitizePluginIconSvg(source: string): SanitizedPluginIcon | null {
  let document = new DOMParser().parseFromString(source, 'image/svg+xml')
  // Why: inline-style SVGs often omit xmlns, which HTML tolerates but the XML parser does not.
  if (document.documentElement.namespaceURI === null) {
    document = new DOMParser().parseFromString(
      source.replace(/<svg(?=[\s>/])/, `<svg xmlns="${SVG_NS}"`),
      'image/svg+xml'
    )
  }
  const root = document.documentElement
  if (
    document.getElementsByTagName('parsererror').length > 0 ||
    root.namespaceURI !== SVG_NS ||
    root.localName !== 'svg'
  ) {
    return null
  }
  const paints = new Set<string>()
  const visit = (element: Element): void => {
    // Why copies: removing nodes mutates the live collections.
    for (const child of Array.from(element.children)) {
      if (child.namespaceURI !== SVG_NS || !ALLOWED_ELEMENTS.has(child.localName)) {
        child.remove()
      } else {
        visit(child)
      }
    }
    for (const attribute of Array.from(element.attributes)) {
      if (
        attribute.namespaceURI !== null ||
        !ALLOWED_ATTRIBUTES.has(attribute.localName) ||
        !isSafeAttributeValue(attribute.value)
      ) {
        element.removeAttributeNode(attribute)
      } else if (PAINT_ATTRIBUTES.includes(attribute.localName)) {
        paints.add(attribute.value.trim().toLowerCase())
      } else if (attribute.localName === 'style') {
        for (const match of attribute.value.matchAll(
          /(?:^|;)\s*(?:fill|stroke|stop-color|color)\s*:\s*([^;]+)/gi
        )) {
          paints.add((match[1] ?? '').trim().toLowerCase())
        }
      }
    }
  }
  visit(root)
  if (!hasDrawableContent(root)) {
    return null
  }
  paints.delete('none')
  return {
    svg: new XMLSerializer().serializeToString(root),
    monochrome: paints.size === 1 && paints.has('currentcolor') && !hasDefaultFill(root)
  }
}
