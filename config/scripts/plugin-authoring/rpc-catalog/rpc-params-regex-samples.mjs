// Strings a JSON Schema `pattern` admits, so counterexamples for patterned fields are values base really accepts.
// Covers the regex subset RPC params use (classes, escapes, groups, alternation, quantifiers); every sample is
// checked against the full pattern, so an unsupported construct yields fewer samples, never a wrong one.

// Characters tried, in order, for each single-character atom (class, escape, dot).
const CHAR_POOL = [...'a0bcdefABCDEFxyzXYZ123456789_-.:/+=@# ', "'", '\\', '\t']
const UNBOUNDED_EXTRA = 3

function parse(pattern) {
  let index = 0
  const peek = () => pattern[index]

  function parseAlternation() {
    const options = [parseSequence()]
    while (peek() === '|') {
      index++
      options.push(parseSequence())
    }
    return { kind: 'alt', options }
  }

  function parseSequence() {
    const items = []
    while (index < pattern.length && peek() !== '|' && peek() !== ')') {
      const atom = parseAtom()
      const { min, max } = parseQuantifier()
      if (atom) {
        items.push({ atom, min, max })
      }
    }
    return items
  }

  function parseAtom() {
    const char = pattern[index++]
    if (char === '^' || char === '$') {
      return null
    }
    if (char === '(') {
      let lookaround = false
      const marker = /^\?(?::|<?[=!]|<[^>]+>)/.exec(pattern.slice(index))
      if (marker) {
        lookaround = /[=!]$/.test(marker[0])
        index += marker[0].length
      }
      const inner = parseAlternation()
      index++
      return lookaround ? null : { kind: 'group', inner }
    }
    if (char === '[') {
      const start = index - 1
      if (peek() === '^') {
        index++
      }
      if (peek() === ']') {
        index++
      }
      while (index < pattern.length && peek() !== ']') {
        index += peek() === '\\' ? 2 : 1
      }
      index++
      return { kind: 'char', source: pattern.slice(start, index) }
    }
    if (char === '\\') {
      const next = pattern[index++]
      if ((next === 'p' || next === 'P') && peek() === '{') {
        const end = pattern.indexOf('}', index)
        const source = pattern.slice(index - 2, end + 1)
        index = end + 1
        return { kind: 'char', source }
      }
      return { kind: 'char', source: `\\${next}` }
    }
    return char === '.' ? { kind: 'char', source: '.' } : { kind: 'literal', char }
  }

  function parseQuantifier() {
    const char = peek()
    let bounds = null
    if (char === '?') {
      bounds = { min: 0, max: 1 }
    } else if (char === '*') {
      bounds = { min: 0, max: Infinity }
    } else if (char === '+') {
      bounds = { min: 1, max: Infinity }
    } else if (char === '{') {
      const match = /^\{(\d+)(,(\d*))?\}/.exec(pattern.slice(index))
      if (match) {
        index += match[0].length - 1
        const min = Number(match[1])
        bounds = { min, max: match[2] ? (match[3] ? Number(match[3]) : Infinity) : min }
      }
    }
    if (!bounds) {
      return { min: 1, max: 1 }
    }
    index++
    if (peek() === '?') {
      index++
    }
    return bounds
  }

  return parseAlternation()
}

function generate(node, choice, longest) {
  if (node.kind === 'alt') {
    const option = node.options[Math.min(choice, node.options.length - 1)]
    return option.map((item) => generateItem(item, choice, longest)).join('')
  }
  if (node.kind === 'group') {
    return generate(node.inner, choice, longest)
  }
  if (node.kind === 'literal') {
    return node.char
  }
  const matcher = new RegExp(`^(?:${node.source})$`, 'u')
  const found = CHAR_POOL.find((char) => matcher.test(char))
  if (found === undefined) {
    throw new Error('no sample character')
  }
  return found
}

function generateItem({ atom, min, max }, choice, longest) {
  const count = longest ? (Number.isFinite(max) ? max : min + UNBOUNDED_EXTRA) : min
  return Array.from({ length: count }, () => generate(atom, choice, longest)).join('')
}

function widestAlternation(node) {
  if (node.kind === 'group') {
    return widestAlternation(node.inner)
  }
  if (node.kind !== 'alt') {
    return 1
  }
  const nested = node.options.flat().map(({ atom }) => widestAlternation(atom))
  return Math.max(node.options.length, ...nested)
}

/** Distinct strings matching `pattern`, shortest first, one per top-level alternative where it can. */
export function sampleStringsForPattern(pattern) {
  let full
  let tree
  try {
    full = new RegExp(pattern, 'u')
    tree = parse(pattern)
  } catch {
    return []
  }
  const samples = new Set()
  const choices = Math.min(widestAlternation(tree), 4)
  for (const longest of [false, true]) {
    for (let choice = 0; choice < choices; choice++) {
      try {
        const sample = generate(tree, choice, longest)
        if (full.test(sample)) {
          samples.add(sample)
        }
      } catch {
        // An atom no pool character satisfies: this combination has no sample.
      }
    }
  }
  return [...samples]
}
