export type MobileArtifactKind = 'image' | 'vector' | 'html' | 'other'

// SVG is read as text so the same reply feeds both the drawing and its source view.
const IMAGE_MIME_BY_EXTENSION: Readonly<Record<string, string>> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  jfif: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  bmp: 'image/bmp',
  ico: 'image/x-icon',
  avif: 'image/avif'
}

const HTML_EXTENSIONS = new Set(['html', 'htm'])

function extensionOf(path: string): string {
  const base = path.split(/[\\/]/).pop() ?? ''
  const dot = base.lastIndexOf('.')
  if (dot <= 0) {
    return ''
  }
  return base.slice(dot + 1).toLowerCase()
}

export function mobileImageMimeType(path: string): string | null {
  return IMAGE_MIME_BY_EXTENSION[extensionOf(path)] ?? null
}

export function classifyMobileArtifact(path: string): MobileArtifactKind {
  const ext = extensionOf(path)
  if (ext in IMAGE_MIME_BY_EXTENSION) {
    return 'image'
  }
  if (ext === 'svg') {
    return 'vector'
  }
  if (HTML_EXTENSIONS.has(ext)) {
    return 'html'
  }
  return 'other'
}
