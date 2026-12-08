/** `default`, `*` (namespace) or an exported name. */
export type ImportedName = string

export type ImportBinding = {
  local: string
  imported: ImportedName
  offset: number
}

export type ImportStatement = {
  specifier: string
  /** Offsets of the specifier text, quotes excluded. */
  specifierStart: number
  specifierEnd: number
  bindings: ImportBinding[]
}

export type ImportNavigationRequest = {
  specifier: string
  /** Null when the cursor is on the module path rather than a name. */
  imported: ImportedName | null
}

export type ExportLookup =
  | { kind: 'declared'; offset: number }
  | { kind: 'forwarded'; specifier: string; imported: ImportedName }
  | { kind: 'star'; specifiers: string[] }

const IDENTIFIER = String.raw`[A-Za-z_$][\w$]*`
const QUOTED = String.raw`(?<quote>['"])([^'"\n]+)\k<quote>`

/** Replaces comments with spaces so offsets still line up with the source. */
export function blankComments(source: string): string {
  let out = ''
  let index = 0
  let quote: string | null = null
  while (index < source.length) {
    const char = source[index]
    const next = source[index + 1]
    if (quote) {
      out += char
      if (char === '\\' && next !== undefined) {
        out += next
        index += 2
        continue
      }
      if (char === quote || (char === '\n' && quote !== '`')) {
        quote = null
      }
      index += 1
      continue
    }
    if (char === '"' || char === "'" || char === '`') {
      quote = char
      out += char
      index += 1
      continue
    }
    if (char === '/' && next === '/') {
      const end = source.indexOf('\n', index)
      const stop = end === -1 ? source.length : end
      out += ' '.repeat(stop - index)
      index = stop
      continue
    }
    if (char === '/' && next === '*') {
      const end = source.indexOf('*/', index + 2)
      const stop = end === -1 ? source.length : end + 2
      out += source.slice(index, stop).replace(/[^\n]/g, ' ')
      index = stop
      continue
    }
    out += char
    index += 1
  }
  return out
}

function parseNamedList(
  list: string,
  listOffset: number,
  reverse: boolean
): { local: string; imported: string; offset: number }[] {
  const entries: { local: string; imported: string; offset: number }[] = []
  const entry = new RegExp(
    String.raw`(?:\btype\s+)?(${IDENTIFIER}|default)(?:\s+as\s+(${IDENTIFIER}|default))?`,
    'g'
  )
  for (const match of list.matchAll(entry)) {
    const [, first = '', second] = match
    const start = listOffset + (match.index ?? 0) + match[0].lastIndexOf(second ?? first)
    // Import lists read `imported as local`; export lists read `local as exported`.
    entries.push(
      reverse
        ? { local: first, imported: second ?? first, offset: start }
        : { local: second ?? first, imported: first, offset: start }
    )
  }
  return entries
}

function parseImportClause(clause: string, clauseOffset: number): ImportBinding[] {
  const bindings: ImportBinding[] = []
  const braceStart = clause.indexOf('{')
  if (braceStart !== -1) {
    const braceEnd = clause.indexOf('}', braceStart)
    const list = clause.slice(braceStart + 1, braceEnd === -1 ? undefined : braceEnd)
    bindings.push(...parseNamedList(list, clauseOffset + braceStart + 1, false))
  }
  const head = braceStart === -1 ? clause : clause.slice(0, braceStart)
  const namespace = new RegExp(String.raw`\*\s*as\s+(${IDENTIFIER})`).exec(head)
  if (namespace?.[1]) {
    bindings.push({
      local: namespace[1],
      imported: '*',
      offset: clauseOffset + namespace.index + namespace[0].lastIndexOf(namespace[1])
    })
  }
  const defaultName = new RegExp(String.raw`^\s*(?:type\s+)?(${IDENTIFIER})\s*(?:,|$)`).exec(head)
  if (defaultName?.[1] && defaultName[1] !== 'type') {
    bindings.push({
      local: defaultName[1],
      imported: 'default',
      offset: clauseOffset + defaultName[0].indexOf(defaultName[1])
    })
  }
  return bindings
}

/** Finds `import`/`export … from`, `import()` and `require()` module paths with their bindings. */
export function scanImportStatements(source: string): ImportStatement[] {
  const text = blankComments(source)
  const statements: ImportStatement[] = []
  const fromForm = new RegExp(
    String.raw`\b(import|export)\s+((?:type\s+)?[^;'"]*?)\s*\bfrom\s*${QUOTED}`,
    'g'
  )
  for (const match of text.matchAll(fromForm)) {
    const [whole, keyword, clause = '', , specifier = ''] = match
    const start = match.index ?? 0
    const specifierStart = start + whole.length - specifier.length - 1
    const clauseOffset = start + whole.indexOf(clause, keyword?.length ?? 0)
    statements.push({
      specifier,
      specifierStart,
      specifierEnd: specifierStart + specifier.length,
      bindings: keyword === 'import' ? parseImportClause(clause, clauseOffset) : []
    })
  }
  const bareForm = new RegExp(
    String.raw`(?:\bimport\s*|\bimport\s*\(\s*|\brequire\s*\(\s*)${QUOTED}`,
    'g'
  )
  for (const match of text.matchAll(bareForm)) {
    const [whole, , specifier = ''] = match
    const specifierStart = (match.index ?? 0) + whole.length - specifier.length - 1
    statements.push({
      specifier,
      specifierStart,
      specifierEnd: specifierStart + specifier.length,
      bindings: []
    })
  }
  return statements
}

/**
 * Picks what Go to Definition should follow: the module path under the cursor, or the import
 * binding the built-in answer landed on (the worker answers an imported name with its binding).
 */
export function findImportNavigationRequest(
  statements: readonly ImportStatement[],
  cursorOffset: number,
  sameFileDefinitionOffsets: readonly number[]
): ImportNavigationRequest | null {
  for (const statement of statements) {
    if (cursorOffset >= statement.specifierStart && cursorOffset <= statement.specifierEnd) {
      return { specifier: statement.specifier, imported: null }
    }
  }
  for (const statement of statements) {
    for (const binding of statement.bindings) {
      if (sameFileDefinitionOffsets.includes(binding.offset)) {
        return { specifier: statement.specifier, imported: binding.imported }
      }
    }
  }
  return null
}

/** Where a module declares or forwards an export, for one hop of import following. */
export function findExport(source: string, imported: ImportedName): ExportLookup | null {
  const text = blankComments(source)
  if (imported === '*') {
    return { kind: 'declared', offset: 0 }
  }
  if (imported === 'default') {
    const named = new RegExp(
      String.raw`\bexport\s+default\s+(?:async\s+)?(?:abstract\s+)?(?:function\s*\*?|class)\s*(${IDENTIFIER})`
    ).exec(text)
    if (named?.[1]) {
      return { kind: 'declared', offset: named.index + named[0].lastIndexOf(named[1]) }
    }
    const plain = /\bexport\s+default\b/.exec(text)
    if (plain) {
      return { kind: 'declared', offset: plain.index }
    }
  } else {
    const declared = declarationOffset(text, imported, true)
    if (declared !== null) {
      return { kind: 'declared', offset: declared }
    }
  }

  const lists = new RegExp(
    String.raw`\bexport\s+(?:type\s+)?\{([^}]*)\}(?:\s*from\s*${QUOTED})?`,
    'g'
  )
  for (const match of text.matchAll(lists)) {
    const [whole, list = '', , specifier] = match
    const listOffset = (match.index ?? 0) + whole.indexOf('{') + 1
    const entry = parseNamedList(list, listOffset, true).find((item) => item.imported === imported)
    if (!entry) {
      continue
    }
    if (specifier) {
      return { kind: 'forwarded', specifier, imported: entry.local }
    }
    const imports = scanImportStatements(source)
    for (const statement of imports) {
      const binding = statement.bindings.find((item) => item.local === entry.local)
      if (binding) {
        return { kind: 'forwarded', specifier: statement.specifier, imported: binding.imported }
      }
    }
    const local = declarationOffset(text, entry.local, false)
    return { kind: 'declared', offset: local ?? entry.offset }
  }

  const namespaceForward = new RegExp(
    String.raw`\bexport\s*\*\s*as\s+(${IDENTIFIER})\s*from\s*${QUOTED}`,
    'g'
  )
  for (const match of text.matchAll(namespaceForward)) {
    if (match[1] === imported && match[3]) {
      return { kind: 'forwarded', specifier: match[3], imported: '*' }
    }
  }

  const stars = [
    ...text.matchAll(new RegExp(String.raw`\bexport\s*\*\s*from\s*${QUOTED}`, 'g'))
  ].flatMap((match) => (match[2] ? [match[2]] : []))
  return stars.length > 0 ? { kind: 'star', specifiers: stars } : null
}

function declarationOffset(text: string, name: string, exported: boolean): number | null {
  const prefix = exported ? String.raw`\bexport\s+(?:declare\s+)?` : String.raw`(?:^|[\s;])`
  const declaration = new RegExp(
    String.raw`${prefix}(?:async\s+)?(?:abstract\s+)?(?:function\s*\*?|class|const|let|var|interface|type|enum|namespace)\s+(${escapeIdentifier(name)})(?![\w$])`,
    'm'
  )
  const match = declaration.exec(text)
  return match?.[1] ? match.index + match[0].lastIndexOf(match[1]) : null
}

function escapeIdentifier(name: string): string {
  return name.replace(/\$/g, '\\$')
}
