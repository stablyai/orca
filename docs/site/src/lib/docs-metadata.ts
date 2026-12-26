import { execFileSync } from 'node:child_process'
import { readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { docsVersioning } from '../../versioning.config'

const docsRoot = join(/*turbopackIgnore: true*/ process.cwd(), 'content', 'docs')
const lastModifiedCache = new Map<string, Date>()
let gitLastModifiedIndex: Map<string, Date> | null = null

function loadGitLastModifiedIndex(): Map<string, Date> {
  if (gitLastModifiedIndex) {
    return gitLastModifiedIndex
  }
  const index = new Map<string, Date>()
  try {
    // Single-pass git log populates every doc timestamp once instead of spawning git per page.
    const output = execFileSync(
      'git',
      [
        '-c',
        'core.quotepath=off',
        'log',
        '--cc',
        '--format=commit:%cI',
        '--name-only',
        '--',
        'content/docs'
      ],
      {
        cwd: process.cwd(),
        encoding: 'utf8',
        maxBuffer: 16 * 1024 * 1024,
        stdio: ['ignore', 'pipe', 'ignore']
      }
    )
    let currentDate: Date | undefined
    for (const rawLine of output.split(/\r?\n/)) {
      const line = rawLine.trim()
      if (!line) {
        continue
      }
      if (line.startsWith('commit:')) {
        const parsed = new Date(line.slice('commit:'.length))
        currentDate = Number.isNaN(parsed.getTime()) ? undefined : parsed
        continue
      }
      if (!currentDate) {
        continue
      }
      const normalized = line.replace(/\\/g, '/')
      const marker = 'content/docs/'
      const markerIndex = normalized.indexOf(marker)
      if (markerIndex === -1) {
        continue
      }
      const relative = normalized.slice(markerIndex + marker.length)
      if (!index.has(relative)) {
        index.set(relative, currentDate)
      }
    }
  } catch {
    // Fall back to filesystem mtime in gitless build environments.
  }
  gitLastModifiedIndex = index
  return index
}

function resolveDocFilePath(relativePath: string): string {
  return join(/*turbopackIgnore: true*/ docsRoot, relativePath)
}

export function getDocGithubEditUrl(relativePath: string): string {
  return `https://github.com/stablyai/orca/blob/main/docs/site/${docsVersioning.current.sourceDir}/${relativePath}`
}

export function getDocRawMarkdownPath(slug?: string[]): string {
  // The orca.dev proxy only forwards `/docs` and `/docs/*`, so `/docs.md` never reaches this app there.
  return slug && slug.length > 0 ? `/docs/${slug.join('/')}.md` : '/docs/index.md'
}

export function getDocLastModified(relativePath: string): Date {
  const normalizedPath = relativePath.replace(/\\/g, '/')
  const cached = lastModifiedCache.get(normalizedPath)
  if (cached) {
    return cached
  }

  let resolved = loadGitLastModifiedIndex().get(normalizedPath)
  if (!resolved) {
    try {
      resolved = statSync(resolveDocFilePath(relativePath)).mtime
    } catch {
      resolved = new Date()
    }
  }

  lastModifiedCache.set(normalizedPath, resolved)
  return resolved
}

export function readCleanDocMarkdown(relativePath: string, title: string, url: string): string {
  const raw = readFileSync(resolveDocFilePath(relativePath), 'utf8')
  const withoutFrontmatter = raw.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n*/, '')
  const cleaned = withoutFrontmatter
    .replace(/^import\s+.*$/gm, '')
    .replace(/<Callout(?:\s+title="([^"]*)")?>([\s\S]*?)<\/Callout>/g, (_m, calloutTitle, body) => {
      const prefix = calloutTitle ? `> **${calloutTitle}:** ` : '> '
      return `${prefix}${body.trim().replace(/\n/g, '\n> ')}`
    })
    .replace(/<ImagePlaceholder[\s\S]*?caption="([^"]*)"[\s\S]*?\/>/g, (_m, caption) => {
      return `*[Figure: ${caption}]*`
    })
    .replace(/\n{3,}/g, '\n\n')
    .trim()

  return `# ${title}\n\nSource: https://orca.dev${url}\n\n${cleaned}\n`
}

export type FaqItem = {
  question: string
  answer: string
}

function truncateCleanly(text: string, maxLength: number): string {
  if (text.length <= maxLength) {
    return text
  }
  const slice = text.slice(0, maxLength)
  const sentenceEnd = Math.max(
    slice.lastIndexOf('. '),
    slice.lastIndexOf('? '),
    slice.lastIndexOf('! ')
  )
  if (sentenceEnd >= Math.floor(maxLength * 0.6)) {
    return slice.slice(0, sentenceEnd + 1).trim()
  }
  const wordEnd = slice.lastIndexOf(' ')
  return (wordEnd > 0 ? slice.slice(0, wordEnd) : slice).trim()
}

export function extractFaqItems(relativePath: string): FaqItem[] {
  const raw = readFileSync(resolveDocFilePath(relativePath), 'utf8')
  const body = raw.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n*/, '').replace(/^import\s+.*$/gm, '')
  const sections = body.split(/^##\s+/m).slice(1)
  const items: FaqItem[] = []

  for (const section of sections) {
    const lines = section.split(/\r?\n/)
    const heading = lines[0]?.replace(/[*_`]/g, '').trim()
    if (!heading || /^(related|next steps|still stuck)/i.test(heading)) {
      continue
    }
    const content = lines
      .slice(1)
      .join('\n')
      .replace(/```[\s\S]*?```/g, (block) => block.replace(/```[^\n]*\n?|\n?```/g, '').trim())
      .replace(/<[^>]+>/g, ' ')
      .replace(/\[([^\]]+)\]\(([^)]+)\)/g, '$1')
      .replace(/^\s*[-*]\s+/gm, '')
      .replace(/[*_`#]/g, '')
      .replace(/\s+/g, ' ')
      .trim()

    if (content.length >= 24) {
      items.push({
        question: heading,
        answer: truncateCleanly(content, 600)
      })
    }
  }

  return items
}
