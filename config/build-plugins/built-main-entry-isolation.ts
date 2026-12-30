import { readFileSync, statSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { type ESTree, parseSync, Visitor } from 'vite'

// Subpaths (electron/main) and node:electron are as unloadable as the bare module under plain Node.
export const ELECTRON_REQUIRE_RE =
  /\b(?:require|import)\(\s*["'`](?:node:)?electron(?:\/[^"'`]+)?["'`]\s*\)/
export const MAIN_ONLY_CHUNK_RE = /^chunks\/main-(?:startup|lazy-)/
export const SHARED_DAEMON_CHUNK_NAMES: ReadonlySet<string> = new Set([
  'node-daemon-startup',
  'node-daemon-desktop',
  'node-daemon-scanner-journal',
  'node-daemon-scanner-shared',
  'node-daemon-zodfree-journal',
  'node-daemon-zodfree-shared',
  'node-daemon-zod-isolated'
])

export function isDaemonHostEntry(name: string): boolean {
  return name === 'daemon-entry' || name === 'daemon-relay-entry'
}

export function isHostBootstrapModule(id: string): boolean {
  return /(?:^|\/)src\/main\/ipc\/pty\/host-env\/host-process-(?:token|bootstrap)\.ts(?:[?#]|$)/.test(
    id.replaceAll('\\', '/')
  )
}

export function isDaemonOnlyChunkFile(relFileName: string): boolean {
  if (!/^chunks\/node-daemon-[^/]+\.[cm]?js$/.test(relFileName)) {
    return false
  }
  // Rolldown's eight-character base64url hash can itself contain a hyphen.
  const name = /^chunks\/(.+)-[\w-]{8}\.[cm]?js$/.exec(relFileName)?.[1]
  return !name || !SHARED_DAEMON_CHUNK_NAMES.has(name)
}

function isFile(path: string) {
  return statSync(path, { throwIfNoEntry: false })?.isFile()
}

function literal(node?: ESTree.Node | null) {
  if (node?.type === 'Literal' && typeof node.value === 'string') {
    return node.value
  }
  return node?.type === 'TemplateLiteral' && !node.expressions.length
    ? node.quasis[0].value.cooked
    : undefined
}

function named(node: ESTree.Node | undefined, name: string) {
  return node?.type === 'Identifier' && node.name === name
}

function memberObject(node: ESTree.Node | undefined, key: string) {
  return node?.type === 'MemberExpression' && !node.computed && named(node.property, key)
    ? node.object
    : undefined
}

function unsequence(node: ESTree.Node) {
  return node.type === 'SequenceExpression' ? node.expressions.at(-1) : node
}

function createdLoader(node: ESTree.Node | null, file: string) {
  if (node?.type !== 'CallExpression') {
    return undefined
  }
  // Rolldown emits (0, e.createRequire)(__filename) in minified CJS.
  const factory = unsequence(node.callee)
  return named(factory, 'createRequire') || memberObject(factory, 'createRequire')
    ? loaderDirectory(node.arguments[0], file)
    : undefined
}

function localPath(request: string) {
  try {
    return /^file:/i.test(request)
      ? fileURLToPath(request)
      : decodeURIComponent(request.split(/[?#]/)[0])
  } catch {
    return undefined
  }
}

function loaderDirectory(base: ESTree.Node | undefined, file: string) {
  const meta = memberObject(base, 'url')
  if (named(base, '__filename') || (meta?.type === 'MetaProperty' && meta.meta.name === 'import')) {
    return dirname(file)
  }
  const url = memberObject(base, 'href')
  if (url?.type === 'CallExpression' && named(url.arguments[0], '__filename')) {
    const mod = memberObject(unsequence(url.callee), 'pathToFileURL')
    if (
      mod?.type === 'CallExpression' &&
      named(mod.callee, 'require') &&
      /^(?:node:)?url$/.test(literal(mod.arguments[0]) ?? '')
    ) {
      return dirname(file)
    }
  }
  const path = localPath(literal(base) ?? '')
  if (!path || !isAbsolute(path)) {
    return undefined
  }
  return path.endsWith('/') || path.endsWith(sep) ? path : dirname(path)
}

// Minified names are reused across scopes. Resolve deferred calls after seeing all declarations.
function addSavedLoads(
  program: ESTree.Program,
  loaders: Map<ESTree.BindingIdentifier, string>,
  add: (arg: ESTree.Node, directory: string) => void
) {
  type Scope = { parent?: Scope; block?: boolean; bindings: Map<string, string | undefined> }
  type Reference = { scope: Scope; name: string }
  let scope: Scope = { bindings: new Map() }
  const names = new Set(Array.from(loaders.keys(), (id) => id.name))
  const calls: (Reference & { arg: ESTree.Node })[] = []
  const writes: Reference[] = []

  function bind(id: ESTree.ParamPattern | ESTree.BindingRestElement | null, target = scope) {
    if (id?.type === 'Identifier' && names.has(id.name)) {
      target.bindings.set(id.name, target.bindings.has(id.name) ? undefined : loaders.get(id))
    } else if (id?.type === 'AssignmentPattern') {
      bind(id.left, target)
    } else if (id?.type === 'RestElement') {
      bind(id.argument, target)
    } else if (id?.type === 'ArrayPattern') {
      for (const item of id.elements) {
        bind(item, target)
      }
    } else if (id?.type === 'ObjectPattern') {
      for (const prop of id.properties) {
        bind(prop.type === 'Property' ? prop.value : prop, target)
      }
    }
  }

  function enterFunction(node: ESTree.Function | ESTree.ArrowFunctionExpression) {
    if (node.type === 'FunctionDeclaration') {
      bind(node.id)
    }
    scope = { parent: scope, bindings: new Map() }
    if (node.type === 'FunctionExpression') {
      bind(node.id)
    }
    for (const param of node.params) {
      bind(param)
    }
  }

  function enterBlock() {
    scope = { parent: scope, block: true, bindings: new Map() }
  }

  function leave() {
    scope = scope.parent!
  }

  function owner({ scope, name }: Reference) {
    while (!scope.bindings.has(name) && scope.parent) {
      scope = scope.parent
    }
    return scope.bindings
  }

  new Visitor({
    FunctionDeclaration: enterFunction,
    'FunctionDeclaration:exit': leave,
    FunctionExpression: enterFunction,
    'FunctionExpression:exit': leave,
    ArrowFunctionExpression: enterFunction,
    'ArrowFunctionExpression:exit': leave,
    BlockStatement: enterBlock,
    'BlockStatement:exit': leave,
    ForStatement: enterBlock,
    'ForStatement:exit': leave,
    ForInStatement: enterBlock,
    'ForInStatement:exit': leave,
    ForOfStatement: enterBlock,
    'ForOfStatement:exit': leave,
    CatchClause({ param }) {
      enterBlock()
      bind(param)
    },
    'CatchClause:exit': leave,
    VariableDeclaration({ kind, declarations }) {
      let target = scope
      while (kind === 'var' && target.block && target.parent) {
        target = target.parent
      }
      for (const decl of declarations) {
        bind(decl.id, target)
      }
    },
    AssignmentExpression({ left }) {
      if (left.type === 'Identifier' && names.has(left.name)) {
        writes.push({ scope, name: left.name })
      }
    },
    CallExpression({ callee, arguments: [arg] }) {
      if (callee.type === 'Identifier' && names.has(callee.name) && literal(arg)) {
        calls.push({ scope, name: callee.name, arg })
      }
    }
  }).visit(program)

  for (const write of writes) {
    owner(write).set(write.name, undefined)
  }
  for (const call of calls) {
    const directory = owner(call).get(call.name)
    if (directory) {
      add(call.arg, directory)
    }
  }
}

const NEEDS_PARSER = [
  // Include (0, m.createRequire)(...) but skip the name in regexes like /createRequire\(/.
  /createRequire[\s/()?]/,
  // Comments, optional calls and extra parentheses around the loader or its argument.
  /\b(?:require|import)\s*(?:\/[*/]|\?\.|\)\s*[(?/)]|\(\s*[(/])/,
  // require.resolve, import.source, import.defer and commented re-exports.
  /\brequire\s*\.|\bimport\s*\.\s*(?:source|defer|\/)|\bfrom\s*\/[*/]/,
  // An escaped ASCII letter can hide a loader name.
  /\\u(?:00|\{0*)(?:[46][1-9a-f]|[57][0-9a])/i
]

// Stop at the opening quote. An apparent request in a comment can overlap a real one.
const REQUEST_START = /\b(?:(?:require|import)\s*\(\s*["'`]|(?:import|from)\s*["'])/g

/** Quoted requests that could be module edges, or null when only a parse can tell. */
function possibleRequests(code: string): string[] | null {
  if (NEEDS_PARSER.some((pattern) => pattern.test(code))) {
    return null
  }
  const requests: string[] = []
  for (const match of code.matchAll(REQUEST_START)) {
    const start = match.index + match[0].length
    const quote = code[start - 1]!
    const end = code.indexOf(quote, start)
    if (end === -1) {
      return null
    }
    const request = code.slice(start, end)
    if (/[\\\r\n\u2028\u2029]/.test(request) || /^(?:node:)?electron/.test(request)) {
      return null
    }
    // Match literal(): skip computed paths but keep scanning for calls inside the substitutions.
    if (quote === '`' && request.includes('${')) {
      continue
    }
    requests.push(request)
  }
  return requests
}

// Audit Rolldown's emitted static and literal module edges, including deferred requires.
// plain-node-entry-smoke-guard.ts checks runtime env preservation across the built CLI entries.
function readChunk(file: string, root: string, exact: boolean) {
  const targets = new Set<string>()
  let electron = false
  function add(source?: ESTree.Node | null, directory = dirname(file)) {
    addRequest(literal(source) ?? '', directory)
  }
  function addRequest(request: string, directory: string) {
    electron ||= /^(?:node:)?electron(?:\/|$)/.test(request)
    const path = localPath(request)
    if (!path || (!path.startsWith('.') && !isAbsolute(path))) {
      return
    }
    const base = resolve(directory, path)
    for (const candidate of [base, `${base}.js`, join(base, 'index.js')]) {
      const rel = relative(root, candidate)
      if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
        continue
      }
      if (/\.[cm]?js$/.test(candidate) && isFile(candidate)) {
        targets.add(candidate)
        break
      }
    }
  }

  const code = readFileSync(file, 'utf8')
  const requests = exact ? null : possibleRequests(code)
  if (requests) {
    try {
      for (const request of requests) {
        addRequest(request, dirname(file))
      }
      return { targets, electron }
    } catch {
      // A comment can look like an invalid path. Retry with real imports and propagate their errors.
      targets.clear()
      electron = false
    }
  }

  const program = parseSync(file, code, { preserveParens: false }).program
  const loaders = new Map<ESTree.BindingIdentifier, string>()
  new Visitor({
    ImportDeclaration: (node) => add(node.source),
    ExportNamedDeclaration: (node) => add(node.source),
    ExportAllDeclaration: (node) => add(node.source),
    ImportExpression: (node) => add(node.source),
    VariableDeclarator(node) {
      const directory = createdLoader(node.init, file)
      if (directory && node.id.type === 'Identifier') {
        loaders.set(node.id, directory)
      }
    },
    CallExpression({ callee, arguments: [arg] }) {
      if (named(callee, 'require') || named(memberObject(callee, 'require'), 'module')) {
        const nested =
          arg?.type === 'CallExpression' && named(memberObject(arg.callee, 'resolve'), 'require')
        add(nested ? arg.arguments[0] : arg)
      } else {
        const directory = createdLoader(callee, file)
        if (directory) {
          add(arg, directory)
        }
      }
    }
  }).visit(program)
  if (loaders.size) {
    addSavedLoads(program, loaders, add)
  }
  return { targets, electron }
}

// Both audits share one graph per output. Never reuse it across builds.
export type BuiltChunkCache = Map<string, ReturnType<typeof readChunk>>

type AuditScope = 'plain-node' | 'cli'

/** Parsing every chunk costs ~20 CPU seconds, so parse only to confirm what a text scan suspects. */
function auditEntries(
  scope: AuditScope,
  outMainDir: string,
  entryNames: readonly string[],
  chunks: BuiltChunkCache = new Map(),
  hostChunks: ReadonlySet<string> = new Set()
): string[] {
  const suspected = findViolations(scope, outMainDir, entryNames, chunks, hostChunks, false)
  return suspected.length > 0
    ? findViolations(scope, outMainDir, entryNames, new Map(), hostChunks, true)
    : []
}

function findViolations(
  scope: AuditScope,
  outMainDir: string,
  entryNames: readonly string[],
  chunks: BuiltChunkCache,
  hostChunks: ReadonlySet<string>,
  exact: boolean
): string[] {
  const root = resolve(outMainDir)
  const violations: string[] = []
  for (const name of entryNames) {
    const entry = resolve(root, `${name}.js`)
    if (!isFile(entry)) {
      const kind = scope === 'cli' ? 'CLI entry' : 'entry'
      violations.push(`${name}: missing built ${kind} ${relative(root, entry)}`)
      continue
    }
    const reachable = new Set([entry])
    for (const file of reachable) {
      const rel = relative(root, file).replaceAll('\\', '/')
      const chunk = chunks.get(file) ?? readChunk(file, root, exact)
      chunks.set(file, chunk)
      for (const target of chunk.targets) {
        reachable.add(target)
      }
      const hostOnly =
        hostChunks.has(rel) ||
        /^chunks\/node-daemon-[\w-]{8}\.[cm]?js$/.test(rel) ||
        isDaemonHostEntry(rel.replace(/\.js$/, ''))
      if (scope === 'cli' && isDaemonOnlyChunkFile(rel)) {
        violations.push(`${name}: reaches daemon-only chunk ${rel}`)
      } else if (hostOnly && !isDaemonHostEntry(name)) {
        violations.push(`${name}: reaches host bootstrap in ${rel}`)
      }
      if (scope === 'plain-node' && MAIN_ONLY_CHUNK_RE.test(rel)) {
        violations.push(`${name}: reaches Electron-main chunk ${rel}`)
      }
      if (scope === 'plain-node' && chunk.electron) {
        violations.push(`${name}: reaches electron require/import in ${rel}`)
      }
    }
  }
  return violations
}

export const auditBuiltOutMainEntries = auditEntries.bind(null, 'plain-node')
export const auditBuiltCliOutMainEntries = auditEntries.bind(null, 'cli')
