import { IMAGE_FILE_EXTENSIONS } from '#shared/file-preview/image-mime-types'

const WIKI_IMAGE_PREFIX = '#orca-wiki-image='

export function parseMarkdownWikiImage(body: string) {
  const [target, size, extra] = body.split('|')
  const path = target.trim()
  if (
    !IMAGE_FILE_EXTENSIONS.some((extension) => path.toLowerCase().endsWith(extension)) ||
    /[[\]\r\n]/.test(path) ||
    path.includes('\0') ||
    /^(?:[\\/]|[\w+.-]+:)/.test(path) ||
    path.split(/[\\/]/).includes('..') ||
    extra !== undefined
  ) {
    return null
  }
  const dimensions = size?.trim().match(/^([1-9]\d{0,4})(?:x([1-9]\d{0,4}))?$/)
  if (size !== undefined && !dimensions) {
    return null
  }
  try {
    const href = path.split(/[\\/]/).map(encodeURIComponent).join('/')
    return {
      src: `${WIKI_IMAGE_PREFIX}${href}`,
      alt: path.split(/[\\/]/).at(-1) ?? path,
      width: dimensions ? Number(dimensions[1]) : undefined,
      height: dimensions?.[2] ? Number(dimensions[2]) : undefined
    }
  } catch {
    return null
  }
}

export function markdownWikiImageHref(src: string): string | null {
  if (!src.startsWith(WIKI_IMAGE_PREFIX)) {
    return null
  }
  const href = src.slice(WIKI_IMAGE_PREFIX.length)
  try {
    // An authored URL with our prefix must obey the same path rules as a parsed embed.
    const image = parseMarkdownWikiImage(decodeURIComponent(href))
    return image?.src === src ? href : null
  } catch {
    return null
  }
}
