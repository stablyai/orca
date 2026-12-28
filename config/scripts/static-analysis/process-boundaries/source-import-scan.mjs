const GAP = String.raw`(?:\s|\/\*(?:[^*]|\*(?!\/))*\*\/|\/\/.*\n)*`
// An empty clause, or one that starts with an inline `type` name. Bun and esbuild differ on `import {} from` and
// on `export { type A } from` with nothing but types.
const TYPE_FIRST_CLAUSE = new RegExp(
  String.raw`\{(${GAP}(?:type\b(?!\s*[:?(])(?:\/\*(?:[^*]|\*(?!\/))*\*\/|\/\/.*\n|[^{}/]|\/(?![/*]))*)?)\}${GAP}from\b`,
  'g'
)
const COMMENTS = /\/\*[\s\S]*?\*\/|\/\/.*/g

// Loads whose edge depends on dead-code folding, or that Bun does not report: require(), import(), import x = require().
const ESBUILD_ONLY = [
  // Prose ("require a", "requires") is not a callee; `(require as Loader)('./x')` is.
  /\brequire\b(?!\s+(?!as\b|satisfies\b)[a-z])/,
  // `require` spelled with an escaped letter.
  /\\u(?:00|\{0*)(?:7[125]|6[59])/i,
  new RegExp(String.raw`\bimport${GAP}(?:\(|\.${GAP}(?!meta\b))`),
  /\bimport\s+(?:defer|source)\b/,
  new RegExp(String.raw`['"]${GAP}(?:with|assert)${GAP}\{`)
]

function hasOnlyTypeNames(contents) {
  for (const [, clause] of contents.matchAll(TYPE_FIRST_CLAUSE)) {
    const names = clause
      .replace(COMMENTS, ' ')
      .split(',')
      .map((name) => name.trim())
      .filter(Boolean)
    if (names.every((name) => /^type\b/.test(name))) {
      return true
    }
  }
  return false
}

const transpilers = new Map()

function transpilerFor(file) {
  const extension = /\.([cm]?[jt]sx?)$/.exec(file)?.[1]
  if (!extension) {
    return null
  }
  const loader = extension.replace(/^[cm]/, '')
  if (!transpilers.has(loader)) {
    // A build drops an unused import only from TypeScript, where it may name a type.
    transpilers.set(
      loader,
      new Bun.Transpiler({ loader, trimUnusedImports: loader.startsWith('ts') })
    )
  }
  return transpilers.get(loader)
}

function isValidJson(contents) {
  try {
    JSON.parse(contents)
    return true
  } catch {
    return false
  }
}

/** Specifiers of the static imports and re-exports a build keeps, in esbuild's order; null when only esbuild can answer exactly. */
export function scanStaticImports(file, contents) {
  if (file.endsWith('.json')) {
    return isValidJson(contents) ? [] : null
  }
  const transpiler = transpilerFor(file)
  if (
    !transpiler ||
    ESBUILD_ONLY.some((pattern) => pattern.test(contents)) ||
    hasOnlyTypeNames(contents)
  ) {
    return null
  }
  try {
    return transpiler.scan(contents).imports.map((edge) => edge.path)
  } catch {
    // esbuild decides whether the file is broken, and words the error.
    return null
  }
}
