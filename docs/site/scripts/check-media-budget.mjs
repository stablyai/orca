import { readdirSync, readFileSync, statSync } from 'node:fs'
import { extname, join, relative } from 'node:path'

const siteRoot = process.cwd()
const publicDir = join(siteRoot, 'public')
const contentDir = join(siteRoot, 'content/docs')

const MAX_IMAGE_BYTES = 250 * 1024
const MAX_TOTAL_PUBLIC_BYTES = 3 * 1024 * 1024
const FORBIDDEN_EXTENSIONS = new Set([
  '.gif',
  '.mp4',
  '.mov',
  '.webm',
  '.avi',
  '.mkv',
  '.bmp',
  '.tif',
  '.tiff',
  '.wav',
  '.mp3',
  '.psd'
])

function walkFiles(dir) {
  const out = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      out.push(...walkFiles(full))
    } else if (entry.isFile()) {
      out.push(full)
    }
  }
  return out
}

const errors = []
let totalPublicBytes = 0

for (const file of walkFiles(publicDir)) {
  const rel = relative(siteRoot, file)
  const ext = extname(file).toLowerCase()
  const size = statSync(file).size
  totalPublicBytes += size

  if (FORBIDDEN_EXTENSIONS.has(ext)) {
    errors.push(
      `Forbidden heavy media format in git: ${rel} (${(size / 1024).toFixed(1)} KB). Host videos/GIFs externally (e.g. Cloudflare R2 via NEXT_PUBLIC_DOCS_MEDIA_BASE) instead of committing them to stablyai/orca.`
    )
    continue
  }

  if (size > MAX_IMAGE_BYTES) {
    errors.push(
      `Asset exceeds ${(MAX_IMAGE_BYTES / 1024).toFixed(0)} KB limit: ${rel} (${(size / 1024).toFixed(1)} KB). Compress to WebP/AVIF or host externally.`
    )
  }
}

if (totalPublicBytes > MAX_TOTAL_PUBLIC_BYTES) {
  errors.push(
    `Total docs/site/public size ${(totalPublicBytes / (1024 * 1024)).toFixed(2)} MB exceeds ${(MAX_TOTAL_PUBLIC_BYTES / (1024 * 1024)).toFixed(1)} MB budget.`
  )
}

for (const file of walkFiles(contentDir)) {
  if (!file.endsWith('.mdx')) {
    continue
  }
  const rel = relative(siteRoot, file)
  const text = readFileSync(file, 'utf8')

  if (text.includes('/whats-new/')) {
    errors.push(
      `${rel}: contains "/whats-new/" path; use "/docs/videos/<clip>.mp4" for animated demos or host static docs assets under "/docs/".`
    )
  }

  if (/https?:\/\/(?:www\.)?onorca\.dev\b/i.test(text)) {
    errors.push(`${rel}: contains legacy "onorca.dev" website URL; use "https://orca.dev".`)
  }

  const mediaMatches = [
    ...text.matchAll(/\bsrc=["'](\/docs\/[^"']+)["']/g),
    ...text.matchAll(/!\[[^\]]*\]\((\/docs\/[^)\s]+)\)/g)
  ]

  for (const match of mediaMatches) {
    const mediaPath = match[1]
    if (mediaPath.startsWith('/docs/videos/')) {
      if (!mediaPath.endsWith('.mp4')) {
        errors.push(`${rel}: animated clip "${mediaPath}" must use .mp4 extension.`)
      }
      continue
    }
    const diskPath = join(publicDir, mediaPath.replace(/^\/+/, ''))
    try {
      if (!statSync(diskPath).isFile()) {
        errors.push(`${rel}: referenced media "${mediaPath}" is not a file.`)
      }
    } catch {
      errors.push(`${rel}: referenced media "${mediaPath}" does not exist in docs/site/public/.`)
    }
  }
}

if (errors.length > 0) {
  console.error('Docs media guard failed:')
  for (const err of errors) {
    console.error(`  - ${err}`)
  }
  process.exit(1)
}

console.log(
  `Docs media guard passed: ${(totalPublicBytes / 1024).toFixed(1)} KB total across docs/site/public/.`
)
