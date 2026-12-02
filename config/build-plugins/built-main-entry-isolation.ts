import { existsSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'

// Subpaths (electron/main) and node:electron are as unloadable as the bare module under plain Node.
export const ELECTRON_REQUIRE_RE =
  /\b(?:require|import)\(\s*["'`](?:node:)?electron(?:\/[^"'`]+)?["'`]\s*\)/
export const MAIN_ONLY_CHUNK_RE = /^chunks\/main-(?:startup|lazy-)/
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

/** Walks every guarded entry's transitive relative require/import graph inside a built `out/main`. */
export function auditBuiltOutMainEntries(
  outMainDir: string,
  entryNames: readonly string[]
): string[] {
  const rootDir = resolve(outMainDir)
  const violations: string[] = []
  for (const entryName of entryNames) {
    const entryPath = resolve(rootDir, `${entryName}.js`)
    if (!existsSync(entryPath) || !statSync(entryPath).isFile()) {
      violations.push(`${entryName}: missing built entry ${relative(rootDir, entryPath)}`)
      continue
    }
    const visited = new Set<string>()
    const stack = [entryPath]
    while (stack.length > 0) {
      const file = stack.pop()!
      if (visited.has(file)) {
        continue
      }
      visited.add(file)
      const rel = relative(rootDir, file).replaceAll('\\', '/')
      if (MAIN_ONLY_CHUNK_RE.test(rel)) {
        violations.push(`${entryName}: reaches Electron-main chunk ${rel}`)
      }
      const source = readFileSync(file, 'utf8')
      if (ELECTRON_REQUIRE_RE.test(source)) {
        violations.push(`${entryName}: reaches electron require/import in ${rel}`)
      }
      for (const match of source.matchAll(RELATIVE_LOAD_RE)) {
        const target = resolveRelativeJsTarget(file, match[2]!)
        if (
          target &&
          target.endsWith('.js') &&
          (target === rootDir || target.startsWith(`${rootDir}${sep}`)) &&
          !visited.has(target)
        ) {
          stack.push(target)
        }
      }
    }
  }
  return violations
}
