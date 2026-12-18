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
  'node-daemon-scanner-shared',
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

function isCreateRequire(node: ESTree.Node) {
  // Rolldown emits (0, e.createRequire)(__filename)(request) in minified CJS.
  const factory = unsequence(node)
  return named(factory, 'createRequire') || !!memberObject(factory, 'createRequire')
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

// Audit Rolldown's emitted static and literal module edges, including deferred requires.
// plain-node-entry-smoke-guard.ts checks runtime env preservation across all 33 built CLI entries.
function readChunk(file: string, root: string) {
  const targets = new Set<string>()
  let electron = false
  function add(source?: ESTree.Node | null, directory = dirname(file)) {
    const request = literal(source) ?? ''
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

  new Visitor({
    ImportDeclaration: (node) => add(node.source),
    ExportNamedDeclaration: (node) => add(node.source),
    ExportAllDeclaration: (node) => add(node.source),
    ImportExpression: (node) => add(node.source),
    CallExpression({ callee, arguments: [arg] }) {
      if (named(callee, 'require')) {
        const nested =
          arg?.type === 'CallExpression' && named(memberObject(arg.callee, 'resolve'), 'require')
        add(nested ? arg.arguments[0] : arg)
      } else if (callee.type === 'CallExpression' && isCreateRequire(callee.callee)) {
        const directory = loaderDirectory(callee.arguments[0], file)
        if (directory) {
          add(arg, directory)
        }
      }
    }
  }).visit(parseSync(file, readFileSync(file, 'utf8'), { preserveParens: false }).program)
  return { targets, electron }
}

// Both audits share one parsed graph per output. Never reuse it across builds.
export type BuiltChunkCache = Map<string, ReturnType<typeof readChunk>>

function auditEntries(
  scope: 'plain-node' | 'cli',
  outMainDir: string,
  entryNames: readonly string[],
  chunks: BuiltChunkCache = new Map(),
  hostChunks: ReadonlySet<string> = new Set()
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
      const chunk = chunks.get(file) ?? readChunk(file, root)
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
