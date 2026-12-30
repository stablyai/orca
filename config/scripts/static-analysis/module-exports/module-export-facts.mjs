import { parseSync } from 'rolldown/utils'

export const ANY_NAME = '*'
// `import './x'` runs the module and reads no export.
const NO_NAME = ''
const DEFAULT = 'default'

// A quoted module path outside an import statement: import(), require(), an import type, vi.importActual(), new URL().
const PATH_STRING = /(['"`])((?:\.{1,2}\/|[@#]|(?:src|mobile|cloud)\/)[^'"`\n$]*)\1/g
// Mocking replaces a module; it reads none of its exports.
const MOCK_CALL = /\b(?:vi|vitest|jest)\s*\.\s*(?:mock|doMock|unmock|doUnmock)\s*\(\s*$/
const IMPORT_CALL = /\bimport\s*\(\s*(?:\/\*[^*]*\*\/\s*)?$/

/** Names in `{ a, b: c, d = 1 }`; null when it nests, spreads or a part starts otherwise. */
function destructuredNames(pattern) {
  if (/[{}[\]]|\.\.\./.test(pattern)) {
    return null
  }
  const names = pattern
    .split(',')
    .filter((part) => part.trim())
    .map((part) => /^\s*([\w$]+)/.exec(part)?.[1])
  return names.every(Boolean) ? names : null
}

/** Members read from a namespace import; null when it is used in any other way. */
function namespaceMembers(text, binding) {
  const name = binding.replace(/\$/g, '\\$&')
  // `x.name` is another object's member; `...name` is a read of the binding.
  const word = new RegExp(String.raw`(?<![\w$]|(?<!\.\.)\.)${name}(?![\w$])`, 'g')
  const members = new Set()
  for (const { index } of text.matchAll(word)) {
    if (/\*\s*as\s+$/.test(text.slice(Math.max(0, index - 20), index))) {
      continue
    }
    const after = text.slice(index + binding.length, index + binding.length + 120)
    const member = /^\s*\??\.\s*([A-Za-z_$][\w$]*)/.exec(after)
    if (!member) {
      return null
    }
    members.add(member[1])
  }
  return [...members]
}

/** Names an `import('./x')` reads when the code around it says so; null when it may read any. */
function importCallNames(text, start, end) {
  const before = text.slice(Math.max(0, start - 600), start)
  const after = text.slice(end, end + 300)
  const typeMember = /^\s*\)\s*\.\s*(?!then\b|catch\b|finally\b)([A-Za-z_$][\w$]*)/.exec(after)
  if (typeMember) {
    return [typeMember[1]]
  }
  const awaited = /\(\s*await\s+import\s*\(\s*$/.test(before)
    ? /^\s*\)\s*\)\s*\.\s*([A-Za-z_$][\w$]*)/.exec(after)
    : null
  if (awaited) {
    return [awaited[1]]
  }
  const then = /^\s*\)\s*\.\s*then\s*\(\s*\(\s*\{([^{}]*)\}\s*\)\s*=>/.exec(after)
  if (then) {
    return destructuredNames(then[1])
  }
  const pattern = /\{([^{}]*)\}\s*=\s*await\s+import\s*\(\s*(?:\/\*[^*]*\*\/\s*)?$/.exec(before)
  return pattern && /^\s*,?\s*\)\s*(?:;|\n|$)/.test(after) ? destructuredNames(pattern[1]) : null
}

/**
 * What one file offers and reads: `exports` ({ name, local, start }), `uses` ([specifier, name], where
 * ANY_NAME reads everything), `stars` (the specifiers of its `export *`) and `comments` ({ start, end }).
 */
export function readModuleExportFacts(file, text) {
  const { module, comments } = parseSync(file, text)
  const exports = []
  const uses = []
  const stars = []
  const statements = []
  for (const { start, end, moduleRequest, entries } of module.staticImports) {
    statements.push([start, end])
    if (entries.length === 0) {
      uses.push([moduleRequest.value, NO_NAME])
    }
    for (const { importName, localName } of entries) {
      const names =
        importName.kind === 'NamespaceObject'
          ? (namespaceMembers(text, localName.value) ?? [ANY_NAME])
          : [importName.kind === 'Default' ? DEFAULT : importName.name]
      uses.push(...names.map((name) => [moduleRequest.value, name]))
    }
  }
  for (const { start, end, entries } of module.staticExports) {
    for (const { moduleRequest, importName, exportName, localName } of entries) {
      const name = exportName.kind === 'Default' ? DEFAULT : exportName.name
      if (!moduleRequest) {
        exports.push({ name, local: localName.name ?? name, start })
        continue
      }
      statements.push([start, end])
      if (importName.kind === 'AllButDefault') {
        stars.push(moduleRequest.value)
        continue
      }
      const source = importName.kind === 'Name' ? importName.name : ANY_NAME
      exports.push({ name, local: null, start })
      uses.push([moduleRequest.value, source])
    }
  }
  for (const match of text.matchAll(PATH_STRING)) {
    const { index } = match
    if (statements.some(([start, end]) => index >= start && index < end)) {
      continue
    }
    const before = text.slice(Math.max(0, index - 60), index)
    if (MOCK_CALL.test(before)) {
      continue
    }
    const names = IMPORT_CALL.test(before)
      ? importCallNames(text, index, index + match[0].length)
      : null
    uses.push(...(names ?? [ANY_NAME]).map((name) => [match[2], name]))
  }
  return { exports, uses, stars, comments: comments.map(({ start, end }) => ({ start, end })) }
}

// Workers and the clone cache share this format. Most files export every name as written.
export function packedModuleExportFacts(file, text) {
  const { exports, uses, stars, comments } = readModuleExportFacts(file, text)
  const names = new Map()
  for (const [specifier, name] of uses) {
    names.set(specifier, (names.get(specifier) ?? new Set()).add(name))
  }
  const offsets = []
  for (const { start, end } of comments) {
    offsets.push(start, end)
  }
  return [
    exports.map(({ name }) => name),
    exports.some(({ name, local }) => name !== local) ? exports.map(({ local }) => local) : null,
    [...names].map(([specifier, used]) => [specifier, ...used]),
    stars,
    offsets
  ]
}
