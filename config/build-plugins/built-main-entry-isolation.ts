// Static checks cover conventional module requests and aliases. Layer 1 requires a live host token.
// Layer 3's 198 CLI smoke probes use a Proxy to catch every protected env write during those runs.
import { existsSync, readFileSync, statSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseSync } from 'vite'
import { visitBuiltModuleRequests } from './built-module-requests'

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
  let electron = false
  function addRequest(request: string, kind: 'esm' | 'require', directory = dirname(file)) {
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
        : resolve(directory, request)
    const target = resolveLocalJsTarget(base, root)
    if (target) {
      targets.add(target)
    }
  }

  visitBuiltModuleRequests(parseSync(file, source).program, file, addRequest)
  return { targets, electron }
}

// Both audits share one parsed graph per output. Never reuse it across builds.
export type BuiltChunkCache = Map<string, ReturnType<typeof readChunk>>

function auditEntries(
  outMainDir: string,
  entryNames: readonly string[],
  scope: 'plain-node' | 'cli',
  chunks: BuiltChunkCache
): string[] {
  const root = resolve(outMainDir)
  const violations: string[] = []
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
  entryNames: readonly string[],
  chunks: BuiltChunkCache = new Map()
): string[] {
  return auditEntries(outMainDir, entryNames, 'plain-node', chunks)
}

export function auditBuiltCliOutMainEntries(
  outMainDir: string,
  cliEntryNames: readonly string[],
  chunks: BuiltChunkCache = new Map()
): string[] {
  return auditEntries(outMainDir, cliEntryNames, 'cli', chunks)
}
