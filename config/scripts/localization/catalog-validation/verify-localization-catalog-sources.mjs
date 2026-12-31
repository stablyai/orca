import fs from 'node:fs/promises'
import path from 'node:path'

const SOURCE_EXTENSIONS = new Set(['.ts', '.tsx', '.js', '.jsx', '.mts', '.cts'])
const SKIP_PATH_PARTS = new Set(['.git', 'dist', 'node_modules', 'out', '__snapshots__', 'assets'])
export const KEY_LITERAL_RE = /['"`]([A-Za-z][\w-]*(?:\.[\w-]+)+)['"`]/g
const DYNAMIC_KEY_HEAD_RE =
  /\b(?:t|translate\w*)\(\s*(?:`([A-Za-z][\w-]*\.[\w.-]*)\$\{|['"]([A-Za-z][\w-]*\.[\w.-]*)['"]\s*\+)/g

function isSkippedFile(root, filePath) {
  const relative = path.relative(root, filePath).split(path.sep).join('/')
  if (
    relative.endsWith('.d.ts') ||
    // Build output (bundled engines, protocol schemas) is not translatable source.
    relative.includes('.generated.') ||
    relative.includes('.test.') ||
    relative.includes('.spec.') ||
    relative.includes('/__tests__/')
  ) {
    return true
  }
  return relative.split('/').some((part) => SKIP_PATH_PARTS.has(part))
}

export async function collectSourceFiles(root, dir) {
  if (SOURCE_EXTENSIONS.has(path.extname(dir))) {
    return isSkippedFile(root, dir) ? [] : [dir]
  }
  const entries = await fs.readdir(dir, { withFileTypes: true })
  const files = []

  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      if (!SKIP_PATH_PARTS.has(entry.name)) {
        files.push(...(await collectSourceFiles(root, fullPath)))
      }
      continue
    }
    if (
      entry.isFile() &&
      SOURCE_EXTENSIONS.has(path.extname(entry.name)) &&
      !isSkippedFile(root, fullPath)
    ) {
      files.push(fullPath)
    }
  }

  return files
}

const SOURCE_READ_CONCURRENCY = 64

/** @param {(file: string, text: string) => void} visit */
export async function visitLocalizationSources(root, dir, visit) {
  const files = await collectSourceFiles(root, dir)
  let index = 0
  await Promise.all(
    Array.from({ length: Math.min(SOURCE_READ_CONCURRENCY, files.length) }, async () => {
      while (index < files.length) {
        const file = files[index++]
        visit(file, await fs.readFile(file, 'utf8'))
      }
    })
  )
}

export function collectKeyLiterals(sourceText, evidence) {
  for (const match of sourceText.matchAll(KEY_LITERAL_RE)) {
    evidence.literals.add(match[1])
  }
  for (const match of sourceText.matchAll(DYNAMIC_KEY_HEAD_RE)) {
    evidence.dynamicPrefixes.add(match[1] ?? match[2])
  }
  return evidence
}
