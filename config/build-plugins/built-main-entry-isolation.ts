import { existsSync, readFileSync, statSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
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

// Pure daemon-only chunks (`node-daemon-<hash>.js`, `node-daemon-emulation-<hash>.js`) must stay
// unreachable from CLI entries so daemon-only modules cannot execute inside the CLI (#71704).
export function isDaemonOnlyChunkFile(relFileName: string): boolean {
  if (!/^chunks\/node-daemon-[^/]+\.[cm]?js$/.test(relFileName)) {
    return false
  }
  // Rolldown's eight-character base64url hash can itself contain a hyphen.
  const name = /^chunks\/(.+)-[\w-]{8}\.[cm]?js$/.exec(relFileName)?.[1]
  return !name || !SHARED_DAEMON_CHUNK_NAMES.has(name)
}

function literalRequest(node: ESTree.Argument | undefined): string | undefined {
  if (node?.type === 'Literal' && typeof node.value === 'string') {
    return node.value
  }
  if (node?.type === 'TemplateLiteral' && node.expressions.length === 0) {
    return node.quasis[0]?.value.cooked ?? undefined
  }
  return undefined
}

function memberName(member: ESTree.MemberExpression): string | undefined {
  const { property } = member
  if (!member.computed && property.type === 'Identifier') {
    return property.name
  }
  return property.type === 'Literal' && typeof property.value === 'string'
    ? property.value
    : undefined
}

function requireRequest(argument: ESTree.Argument | undefined): string | undefined {
  if (argument?.type === 'CallExpression') {
    const { callee } = argument
    if (
      callee.type === 'MemberExpression' &&
      callee.object.type === 'Identifier' &&
      callee.object.name === 'require' &&
      memberName(callee) === 'resolve'
    ) {
      return literalRequest(argument.arguments[0])
    }
  }
  return literalRequest(argument)
}

function resolveLocalJsTarget(base: string, root: string): string | undefined {
  for (const candidate of [base, `${base}.js`, join(base, 'index.js')]) {
    const rel = relative(root, candidate)
    if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
      continue
    }
    if (/\.[cm]?js$/.test(candidate) && existsSync(candidate) && statSync(candidate).isFile()) {
      return candidate
    }
  }
  return undefined
}

function readChunk(file: string, root: string) {
  const source = readFileSync(file, 'utf8')
  const targets = new Set<string>()
  const loaders = new Set(['require'])
  let electron = false
  function addRequest(request: string | undefined, kind: 'esm' | 'require') {
    if (!request) {
      return
    }
    const fileUrl = /^file:/i.test(request)
    if (!fileUrl && !request.startsWith('.') && !isAbsolute(request)) {
      electron ||= /^(?:node:)?electron(?:\/|$)/.test(request)
      return
    }
    // Native drive-letter paths would otherwise be parsed as URL schemes.
    const base =
      fileUrl || (kind === 'esm' && !/^[a-z]:/i.test(request))
        ? fileURLToPath(new URL(request, pathToFileURL(file)))
        : resolve(dirname(file), request)
    const target = resolveLocalJsTarget(base, root)
    if (target) {
      targets.add(target)
    }
  }

  // The module summary omits empty re-exports, which still evaluate their source.
  new Visitor({
    ImportDeclaration: (node) => addRequest(node.source.value, 'esm'),
    ExportNamedDeclaration: (node) => addRequest(node.source?.value, 'esm'),
    ExportAllDeclaration: (node) => addRequest(node.source.value, 'esm'),
    ImportExpression: (node) => addRequest(literalRequest(node.source), 'esm'),
    VariableDeclarator({ id, init }) {
      if (id.type !== 'Identifier' || init?.type !== 'CallExpression') {
        return
      }
      const { callee } = init
      if (
        (callee.type === 'Identifier' && callee.name === 'createRequire') ||
        (callee.type === 'MemberExpression' && memberName(callee) === 'createRequire')
      ) {
        loaders.add(id.name)
      }
    },
    CallExpression(node) {
      const { callee } = node
      if (
        (callee.type === 'Identifier' && loaders.has(callee.name)) ||
        (callee.type === 'MemberExpression' && memberName(callee) === 'require')
      ) {
        addRequest(requireRequest(node.arguments[0]), 'require')
      }
    }
  }).visit(parseSync(file, source).program)
  return { targets, electron }
}

function auditEntries(
  outMainDir: string,
  entryNames: readonly string[],
  scope: 'plain-node' | 'cli'
): string[] {
  const root = resolve(outMainDir)
  const violations: string[] = []
  const chunks = new Map<string, ReturnType<typeof readChunk>>()
  for (const name of entryNames) {
    const entry = resolve(root, `${name}.js`)
    if (!existsSync(entry) || !statSync(entry).isFile()) {
      const kind = scope === 'cli' ? 'CLI entry' : 'entry'
      violations.push(`${name}: missing built ${kind} ${relative(root, entry)}`)
      continue
    }
    const visited = new Set<string>()
    const stack = [entry]
    while (stack.length > 0) {
      const file = stack.pop()
      if (!file || visited.has(file)) {
        continue
      }
      visited.add(file)
      const rel = relative(root, file).replaceAll('\\', '/')
      const chunk = chunks.get(file) ?? readChunk(file, root)
      chunks.set(file, chunk)
      stack.push(...chunk.targets)
      if (scope === 'cli') {
        if (isDaemonOnlyChunkFile(rel)) {
          violations.push(`${name}: reaches daemon-only chunk ${rel}`)
        }
        continue
      }
      if (MAIN_ONLY_CHUNK_RE.test(rel)) {
        violations.push(`${name}: reaches Electron-main chunk ${rel}`)
      }
      if (chunk.electron) {
        violations.push(`${name}: reaches electron require/import in ${rel}`)
      }
    }
  }
  return violations
}

export function auditBuiltOutMainEntries(
  outMainDir: string,
  entryNames: readonly string[]
): string[] {
  return auditEntries(outMainDir, entryNames, 'plain-node')
}

export function auditBuiltCliOutMainEntries(
  outMainDir: string,
  cliEntryNames: readonly string[]
): string[] {
  return auditEntries(outMainDir, cliEntryNames, 'cli')
}
