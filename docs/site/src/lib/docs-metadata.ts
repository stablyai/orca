import { execFileSync } from 'node:child_process'
import { readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { docsVersioning } from '../../versioning.config'

const docsRoot = join(/*turbopackIgnore: true*/ process.cwd(), 'content', 'docs')
const lastModifiedCache = new Map<string, Date>()

function resolveDocFilePath(relativePath: string): string {
  return join(/*turbopackIgnore: true*/ docsRoot, relativePath)
}

// Orca Cloud pages are not in the public repository, so they get no edit link.
const PRIVATE_DOC_PREFIXES = ['cloud/']

export function getDocGithubEditUrl(relativePath: string): string | null {
  if (PRIVATE_DOC_PREFIXES.some((prefix) => relativePath.startsWith(prefix))) {
    return null
  }
  return `https://github.com/stablyai/orca/blob/main/docs/site/${docsVersioning.current.sourceDir}/${relativePath}`
}

export function getDocRawMarkdownPath(slug?: string[]): string {
  return slug && slug.length > 0 ? `/docs/raw/${slug.join('/')}` : '/docs/raw'
}

export function getDocLastModified(relativePath: string): Date {
  const cached = lastModifiedCache.get(relativePath)
  if (cached) {
    return cached
  }

  const filePath = resolveDocFilePath(relativePath)
  let resolved: Date | undefined

  try {
    const iso = execFileSync('git', ['log', '-1', '--format=%cI', '--', filePath], {
      cwd: process.cwd(),
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore']
    }).trim()
    if (iso) {
      const parsed = new Date(iso)
      if (!Number.isNaN(parsed.getTime())) {
        resolved = parsed
      }
    }
  } catch {
    // Fall back to filesystem mtime in gitless build environments.
  }

  if (!resolved) {
    try {
      resolved = statSync(filePath).mtime
    } catch {
      resolved = new Date()
    }
  }

  lastModifiedCache.set(relativePath, resolved)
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
