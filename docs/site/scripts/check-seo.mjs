import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'

const siteRoot = process.cwd()
const contentDir = join(siteRoot, 'content/docs')

function walkMdx(dir) {
  const out = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      out.push(...walkMdx(full))
    } else if (entry.isFile() && entry.name.endsWith('.mdx')) {
      out.push(full)
    }
  }
  return out
}

function fileToRoute(file) {
  const rel = relative(contentDir, file)
    .replace(/\\/g, '/')
    .replace(/\.mdx$/, '')
  if (rel === 'index') {
    return '/docs'
  }
  if (rel.endsWith('/index')) {
    return `/docs/${rel.slice(0, -'/index'.length)}`
  }
  return `/docs/${rel}`
}

function parseFrontmatter(text) {
  const match = text.match(/^---\r?\n([\s\S]*?)\r?\n---/)
  if (!match) {
    return {}
  }
  const block = match[1]
  const titleMatch = block.match(/^title:\s*(.+)$/m)
  const descMatch = block.match(/^description:\s*(.+)$/m)
  const stripQuotes = (v) => (v ? v.trim().replace(/^['"]|['"]$/g, '') : '')
  return {
    title: stripQuotes(titleMatch?.[1]),
    description: stripQuotes(descMatch?.[1])
  }
}

const files = walkMdx(contentDir)
const validRoutes = new Set(files.map(fileToRoute))
const seenTitles = new Map()
const seenDescriptions = new Map()
const errors = []

for (const file of files) {
  const rel = relative(siteRoot, file)
  const text = readFileSync(file, 'utf8')
  const { title, description } = parseFrontmatter(text)

  if (!title) {
    errors.push(`${rel}: missing frontmatter "title".`)
  } else {
    const existing = seenTitles.get(title)
    if (existing) {
      errors.push(`${rel}: duplicate title "${title}" (also in ${existing}).`)
    } else {
      seenTitles.set(title, rel)
    }
  }

  if (!description) {
    errors.push(`${rel}: missing frontmatter "description" (required for SEO).`)
  } else {
    if (description.length < 40) {
      errors.push(`${rel}: description too short (${description.length} chars; min 40).`)
    }
    if (description.length > 220) {
      errors.push(`${rel}: description too long (${description.length} chars; max 220).`)
    }
    const existing = seenDescriptions.get(description)
    if (existing) {
      errors.push(`${rel}: duplicate description (also in ${existing}).`)
    } else {
      seenDescriptions.set(description, rel)
    }
  }

  // Strip fenced code blocks before checking internal markdown links.
  const withoutCode = text.replace(/```[\s\S]*?```/g, '')
  for (const match of withoutCode.matchAll(/\]\((\/docs(?:\/[^)#\s]*)?)(?:#[^)\s]*)?\)/g)) {
    const target = match[1].replace(/\/+$/, '') || '/docs'
    if (
      target.startsWith('/docs/og') ||
      target.startsWith('/docs/raw') ||
      target.startsWith('/docs/api') ||
      target === '/docs/sitemap.xml' ||
      target === '/docs/llms.txt' ||
      /\.(png|jpg|jpeg|webp|svg|ico|mp4)$/i.test(target)
    ) {
      continue
    }
    if (!validRoutes.has(target)) {
      errors.push(`${rel}: broken internal docs link "${target}".`)
    }
  }
}

if (errors.length > 0) {
  console.error('Docs SEO & link check failed:')
  for (const err of errors) {
    console.error(`  - ${err}`)
  }
  process.exit(1)
}

console.log(`Docs SEO & link check passed across ${files.length} pages.`)
