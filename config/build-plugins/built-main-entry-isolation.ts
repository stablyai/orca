import { existsSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { parseSync } from 'vite'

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
  if (!/^chunks\/node-daemon-[^/]+\.js$/.test(relFileName)) {
    return false
  }
  // Rolldown's eight-character base64url hash can itself contain a hyphen.
  const name = /^chunks\/(.+)-[\w-]{8}\.js$/.exec(relFileName)?.[1]
  return !name || !SHARED_DAEMON_CHUNK_NAMES.has(name)
}

const RELATIVE_LOAD_RE = /\b(?:require|import)\(\s*([`'"])(\.[^`'"]+)\1\s*\)/g

function resolveRelativeJsTarget(fromFile: string, specifier: string): string | null {
  const base = resolve(dirname(fromFile), specifier)
  for (const candidate of [base, `${base}.js`, join(base, 'index.js')]) {
    if (existsSync(candidate) && statSync(candidate).isFile()) {
      return candidate
    }
  }
  return null
}

function readChunk(file: string, root: string) {
  const source = readFileSync(file, 'utf8')
  const { staticImports, staticExports } = parseSync(file, source).module
  const requests = new Set(staticImports.map((item) => item.moduleRequest.value))
  for (const declaration of staticExports) {
    for (const { moduleRequest } of declaration.entries) {
      if (moduleRequest) {
        requests.add(moduleRequest.value)
      }
    }
  }
  for (const [, , specifier] of source.matchAll(RELATIVE_LOAD_RE)) {
    if (specifier) {
      requests.add(specifier)
    }
  }
  const targets: string[] = []
  let electron = ELECTRON_REQUIRE_RE.test(source)
  for (const request of requests) {
    if (!request.startsWith('.')) {
      electron ||= /^(?:node:)?electron(?:\/|$)/.test(request)
      continue
    }
    const target = resolveRelativeJsTarget(file, request)
    if (target?.endsWith('.js') && target.startsWith(root + sep)) {
      targets.push(target)
    }
  }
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
