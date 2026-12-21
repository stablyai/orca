import { createHash } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import { join, posix } from 'node:path'
import { parse as parseYaml } from 'yaml'
import { EngineError } from '../contracts'
import { LIBRARY_KINDS, type LibraryEntry, type LibraryKind, type LibrarySource } from './types'

const FOLDERS: Record<string, LibraryKind> = {
  knowledge: 'knowledge',
  skills: 'skill',
  agents: 'agent',
  rules: 'rule',
  learnings: 'learning'
}
const FRONT = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/
const SUMMARY_CHARS = 200

export function isLibraryKind(value: string): value is LibraryKind {
  return (LIBRARY_KINDS as readonly string[]).includes(value)
}

function frontMatter(text: string): { data: Record<string, unknown>; body: string } {
  const match = FRONT.exec(text)
  if (!match) {
    return { data: {}, body: text }
  }
  let data: unknown
  try {
    data = parseYaml(match[1], { logLevel: 'error' })
  } catch {
    throw new EngineError('invalid', 'A library file has front matter that is not valid YAML')
  }
  const record = data && typeof data === 'object' && !Array.isArray(data) ? data : {}
  return { data: Object.fromEntries(Object.entries(record)), body: text.slice(match[0].length) }
}

function fallbackTitle(path: string): string {
  const parts = path.replace(/\.md$/, '').split('/')
  const last = parts.at(-1) === 'SKILL' && parts.length > 1 ? parts.at(-2) : parts.at(-1)
  return (last ?? path).replace(/[-_]+/g, ' ')
}

function summarize(body: string): string {
  const paragraph = body
    .split(/\n\s*\n/)
    .map((block) => block.trim())
    .find((block) => block && !block.startsWith('#'))
  return (paragraph ?? '').replace(/\s+/g, ' ').slice(0, SUMMARY_CHARS)
}

export function parseLibraryFile(
  source: LibrarySource,
  kind: LibraryKind,
  path: string,
  text: string
): LibraryEntry {
  const { data, body } = frontMatter(text)
  const heading = /^#\s+(.+)$/m.exec(body)?.[1]
  const named = typeof data.title === 'string' ? data.title : data.name
  const title = (typeof named === 'string' ? named : heading) ?? fallbackTitle(path)
  const described = typeof data.description === 'string' ? data.description : summarize(body)
  return {
    id: `${source}:${path}`,
    source,
    kind,
    path,
    title: title.trim(),
    summary: described.replace(/\s+/g, ' ').trim().slice(0, SUMMARY_CHARS),
    body: body.trim(),
    version: createHash('sha256').update(text).digest('hex').slice(0, 12)
  }
}

async function markdownFiles(dir: string, prefix: string): Promise<string[]> {
  let names
  try {
    names = await readdir(dir, { withFileTypes: true })
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return []
    }
    throw error
  }
  const nested = await Promise.all(
    names
      .filter((entry) => !entry.name.startsWith('.'))
      .sort((a, b) => a.name.localeCompare(b.name))
      .map(async (entry) =>
        entry.isDirectory()
          ? markdownFiles(join(dir, entry.name), posix.join(prefix, entry.name))
          : entry.name.endsWith('.md')
            ? [posix.join(prefix, entry.name)]
            : []
      )
  )
  return nested.flat()
}

/** Reads `knowledge|skills|agents|rules|learnings/**\/*.md` from a git checkout; missing folders are empty. */
export async function scanLibrary(root: string, source: LibrarySource): Promise<LibraryEntry[]> {
  const perFolder = await Promise.all(
    Object.entries(FOLDERS).map(async ([folder, kind]) => {
      const files = await markdownFiles(join(root, folder), folder)
      return Promise.all(
        files.map(async (path) =>
          parseLibraryFile(source, kind, path, await readFile(join(root, path), 'utf8'))
        )
      )
    })
  )
  return perFolder.flat()
}
