const knownMarkupTagNames = new Set(
  `a abbr address area article aside audio b base bdi bdo blockquote body br button canvas caption cite code col colgroup data datalist dd del details dfn dialog div dl dt em embed fieldset figcaption figure footer form h1 h2 h3 h4 h5 h6 head header hgroup hr html i iframe img input ins kbd label legend li link main map mark menu meta meter nav noscript object ol optgroup option output p picture pre progress q rp rt ruby s samp script search section select slot small source span strong style sub summary sup table tbody td template textarea tfoot th thead time title tr track u ul var video wbr fencedframe portal selectedcontent
acronym applet basefont bgsound big blink center command content dir element font frame frameset isindex keygen listing marquee menuitem multicol nextid nobr noembed noframes noindex param plaintext rb rtc shadow spacer strike tt xmp
animate animatemotion animatetransform circle clippath defs desc ellipse feblend fecolormatrix fecomponenttransfer fecomposite feconvolvematrix fediffuselighting fedisplacementmap fedistantlight fedropshadow feflood fefunca fefuncb fefuncg fefuncr fegaussianblur feimage femerge femergenode femorphology feoffset fepointlight fespecularlighting fespotlight fetile feturbulence filter foreignobject g hatch hatchpath image line lineargradient marker mask metadata mpath path pattern polygon polyline radialgradient rect discard set stop svg switch symbol text textpath tspan use view
altglyph altglyphdef altglyphitem animatecolor cursor font-face font-face-format font-face-name font-face-src font-face-uri glyph glyphref hkern missing-glyph solidcolor vkern
annotation annotation-xml maction math menclose merror mfenced mfrac mi mmultiscripts mn mo mover mpadded mphantom mprescripts mroot mrow ms mspace msqrt mstyle msub msubsup msup mtable mtd mtext mtr munder munderover semantics`.split(
    /\s+/
  )
)

function followsAttributeEquals(value: string, index: number): boolean {
  let previous = index - 1
  while (previous >= 0 && /\s/.test(value[previous] ?? '')) {
    previous -= 1
  }
  return value[previous] === '='
}

export function findMobileMarkdownMarkupTagEnd(value: string, start: number): number {
  let quote = ''
  for (let index = start; index < value.length; index += 1) {
    const char = value[index] ?? ''
    if (quote) {
      if (char === quote) {
        quote = ''
      }
      continue
    }
    if ((char === '"' || char === "'") && followsAttributeEquals(value, index)) {
      quote = char
    } else if (char === '<') {
      return -1
    } else if (char === '>') {
      return index
    }
  }
  if (quote) {
    for (let index = start; index < value.length; index += 1) {
      const char = value[index] ?? ''
      if (char === '<') {
        return -1
      }
      if (char === '>') {
        return index
      }
    }
  }
  return -2
}

function nextNestedMarkupCursor(value: string, start: number): number {
  const nestedStart = value.indexOf('<', start + 1)
  if (!followsAttributeEquals(value, nestedStart)) {
    return nestedStart
  }
  const nestedEnd = findMobileMarkdownMarkupTagEnd(value, nestedStart + 1)
  if (nestedEnd < 0) {
    return nestedStart
  }
  return nestedEnd + 1 + Number(value[nestedEnd + 1] === '>')
}

function isMarkupNameStart(char: string): boolean {
  const code = char.charCodeAt(0)
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122)
}

const markupNameCharPattern = /^[A-Za-z0-9:-]$/

function isMarkupNameChar(char: string): boolean {
  return markupNameCharPattern.test(char)
}

function isPairedMarkupOpenerBoundary(char: string): boolean {
  return char === '>' || /\s/.test(char)
}

export function isPairedMarkupOpener(value: string, nameEnd: number, end: number): boolean {
  if (!isPairedMarkupOpenerBoundary(value[nameEnd] ?? '')) {
    return false
  }
  let lastContent = end - 1
  while (lastContent >= nameEnd && /\s/.test(value[lastContent] ?? '')) {
    lastContent -= 1
  }
  return value[lastContent] !== '/'
}

export function findNextPairedMarkupOpener(
  value: string,
  lowerValue: string,
  name: string,
  cursor: number
): number {
  let start = lowerValue.indexOf(`<${name}`, cursor)
  while (start >= 0) {
    const nameEnd = start + name.length + 1
    const end = findMobileMarkdownMarkupTagEnd(value, nameEnd)
    if (end >= 0 && isPairedMarkupOpener(value, nameEnd, end)) {
      return start
    }
    start = lowerValue.indexOf(`<${name}`, start + name.length + 1)
  }
  return -1
}

export function replaceMobileMarkdownPairedMarkupTags(
  value: string,
  tagNames: readonly string[],
  replacement: (name: string, inner: string) => string
): string {
  // ASCII only: toLowerCase turns İ into two code units, and these offsets also index `value`.
  const lowerValue = value.replace(/[A-Z]/g, (letter) => letter.toLowerCase())
  const activeNames = new Set(tagNames)
  const nextStarts = new Map<string, number>()
  const nextClosingStarts = new Map<string, number>()
  let output = ''
  let copyCursor = 0
  let searchCursor = 0

  while (activeNames.size > 0 && searchCursor < value.length) {
    let name = ''
    let start = -1
    for (const candidate of activeNames) {
      let candidateStart = nextStarts.get(candidate) ?? -1
      if (candidateStart < searchCursor) {
        candidateStart = findNextPairedMarkupOpener(value, lowerValue, candidate, searchCursor)
        if (candidateStart < 0) {
          activeNames.delete(candidate)
          nextStarts.delete(candidate)
          continue
        }
        nextStarts.set(candidate, candidateStart)
      }
      if (start < 0 || candidateStart < start) {
        name = candidate
        start = candidateStart
      }
    }
    if (start < 0) {
      break
    }

    const nameEnd = start + name.length + 1
    nextStarts.delete(name)
    const end = findMobileMarkdownMarkupTagEnd(value, nameEnd)

    const closingTag = `</${name}>`
    let closingStart = nextClosingStarts.get(name) ?? -1
    if (closingStart < end + 1) {
      closingStart = lowerValue.indexOf(closingTag, end + 1)
      nextClosingStarts.set(name, closingStart)
    }
    if (closingStart < 0) {
      // No later opener of this name can match once its final closer is behind us.
      activeNames.delete(name)
      searchCursor = start + 1
      continue
    }
    const nestedStart = findNextPairedMarkupOpener(value, lowerValue, name, end + 1)
    if (nestedStart >= 0 && nestedStart < closingStart) {
      nextStarts.set(name, nestedStart)
      searchCursor = nestedStart
      continue
    }

    output += value.slice(copyCursor, start)
    output += replacement(name, value.slice(end + 1, closingStart))
    copyCursor = closingStart + closingTag.length
    searchCursor = copyCursor
  }

  return output + value.slice(copyCursor)
}

function isPlaceholderSuffix(value: string, start: number, end: number): boolean {
  let lastNonSpace = ''
  for (let index = start; index < end; index += 1) {
    const char = value[index] ?? ''
    if (char === '=') {
      return false
    }
    if (!/\s/.test(char)) {
      lastNonSpace = char
    }
  }
  return lastNonSpace !== '/'
}

function closingMarkupTagNames(value: string): Set<string> {
  const names = new Set<string>()
  let cursor = 0
  while (cursor < value.length) {
    const start = value.indexOf('<', cursor)
    if (start === -1) {
      return names
    }
    const end = findMobileMarkdownMarkupTagEnd(value, start + 1)
    if (end < 0) {
      if (end === -2) {
        return names
      }
      cursor = nextNestedMarkupCursor(value, start)
      continue
    }
    if (value[start + 1] !== '/' || !isMarkupNameStart(value[start + 2] ?? '')) {
      cursor = end + 1
      continue
    }
    let nameEnd = start + 3
    while (isMarkupNameChar(value[nameEnd] ?? '')) {
      nameEnd += 1
    }
    let boundary = nameEnd
    while (/\s/.test(value[boundary] ?? '')) {
      boundary += 1
    }
    if (boundary === end) {
      names.add(value.slice(start + 2, nameEnd).toLowerCase())
    }
    cursor = end + 1
  }
  return names
}

/** A line that is only a Markdown mark; its cell needs a no-break space to stay text. */
const LONE_MARK = /^(?:#{1,6}|\+|[-=*_]+|\d{1,9}[.)])$/
/** Row text that could open a Markdown block. A hair space keeps it text; indentation could read as code. */
const ROW_MARK = /^\s*(?:\d+[.)]|[^\s\p{L}\d])/u

function tableTagGap(gap: string, line: string, text: string): string {
  // The source already breaks the line here.
  if (!gap || /^\s*\n/.test(text)) {
    return ''
  }
  const markEnd = LONE_MARK.test(line) ? '\u00A0' : ''
  return gap === '\n' ? `${markEnd}\n${ROW_MARK.test(text) ? '\u200A' : ''}` : markEnd || gap
}

/** Collects the text that is kept, with a gap where a table tag stood between two cells or rows. */
function createTableSpacedText(): {
  append: (text: string) => void
  openTag: (lowerName: string) => void
  text: () => string
} {
  let output = ''
  // Why: reading `output` itself flattens the whole string each time.
  let lastChar = ''
  let line = ''
  // Without a gap, adjacent cells <td>12</td><td>3</td> read as 123.
  let gap = ''
  let gapSpace = ''
  return {
    append: (text) => {
      if (!text) {
        return
      }
      if (gap && !/[\S\n]/.test(text)) {
        gapSpace += text
        return
      }
      const added = tableTagGap(gap, line, text) + gapSpace + text
      gap = gapSpace = ''
      output += added
      lastChar = added.at(-1) ?? lastChar
      const lineStart = added.lastIndexOf('\n') + 1
      // A lone mark is short, so the start of the line is enough. &nbsp; later becomes a space.
      line = ((lineStart ? '' : line) + added.slice(lineStart))
        .replace(/^(?:\s|&nbsp;)+/i, '')
        .slice(0, 16)
    },
    openTag: (lowerName) => {
      if (/\S/.test(lastChar)) {
        gap = lowerName === 'tr' ? '\n' : gap || (/^t[dh]$/.test(lowerName) ? ' ' : '')
      }
    },
    text: () => output
  }
}

/** Whether `<name…>` is text, such as an address, a comparison, a type or a `<placeholder>`, rather than a tag. */
function isAngleText(value: string, start: number, nameEnd: number, end: number): boolean {
  const name = value.slice(start + 1, nameEnd)
  const suffix = value.slice(nameEnd, end)
  const followsWord = /\w/.test(value[start - 1] ?? '')
  const isAutolink =
    nameEnd < end && /^<[A-Za-z][A-Za-z0-9+.-]+:[^\s<>]*>$/.test(value.slice(start, end + 1))
  const isComparison =
    name.length === 1 && suffix.startsWith('=') && followsWord && !/\w/.test(value[start - 2] ?? '')
  if (isAutolink || isComparison) {
    return true
  }
  if (knownMarkupTagNames.has(name.toLowerCase())) {
    return false
  }
  const isGenericDefault =
    followsWord &&
    /^[A-Z][A-Za-z0-9]*$/.test(name) &&
    (/^\s*=/.test(suffix) || /^\s*(?:extends\b|,)[\s\S]*=/.test(suffix)) &&
    !/\/\s*$/.test(suffix)
  // Types such as `Array<string>` and `<T>` pass here too.
  const isPlaceholder =
    !name.includes(':') &&
    (!name.includes('-') || suffix.trim().length === 0) &&
    isPlaceholderSuffix(value, nameEnd, end)
  return isGenericDefault || isPlaceholder
}

/** Whether `<name` with another `<` before its `>` opens a nested type, as in `Map<string, Array<T>>`. */
function opensNestedGeneric(value: string, start: number, nameEnd: number): boolean {
  const name = value.slice(start + 1, nameEnd)
  return (
    /\w/.test(value[start - 1] ?? '') &&
    !/[-:]/.test(name) &&
    !knownMarkupTagNames.has(name.toLowerCase())
  )
}

export function stripMobileMarkdownMarkupTags(value: string): string {
  const kept = createTableSpacedText()
  const closingTagNames = closingMarkupTagNames(value)
  let cursor = 0
  while (cursor < value.length) {
    const start = value.indexOf('<', cursor)
    if (start === -1) {
      kept.append(value.slice(cursor))
      break
    }
    kept.append(value.slice(cursor, start))

    const isClosing = value[start + 1] === '/'
    const nameStart = start + (isClosing ? 2 : 1)
    if (!isMarkupNameStart(value[nameStart] ?? '')) {
      kept.append('<')
      cursor = start + 1
      continue
    }
    let nameEnd = nameStart + 1
    while (isMarkupNameChar(value[nameEnd] ?? '')) {
      nameEnd += 1
    }
    const lowerName = value.slice(nameStart, nameEnd).toLowerCase()
    // A name that is closed somewhere is a tag's.
    const mayBeText = !isClosing && !closingTagNames.has(lowerName)

    const end = findMobileMarkdownMarkupTagEnd(value, nameEnd)
    if (end === -2) {
      kept.append(value.slice(start))
      break
    }
    if (end < 0) {
      const nestedStart = value.indexOf('<', nameEnd)
      if (mayBeText && nestedStart !== -1 && opensNestedGeneric(value, start, nameEnd)) {
        kept.append(value.slice(start, nestedStart))
        cursor = nestedStart
      } else {
        cursor = nextNestedMarkupCursor(value, start)
      }
      continue
    }

    if (mayBeText && isAngleText(value, start, nameEnd, end)) {
      kept.append(value.slice(start, end + 1))
    } else if (!isClosing) {
      kept.openTag(lowerName)
    }
    cursor = end + 1
  }
  return kept.text()
}
