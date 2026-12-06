/**
 * Demo animations resolve from a hosted media base (currently https://orca.dev/whats-new,
 * ready to move to Cloudflare R2 such as https://media.orca.dev via NEXT_PUBLIC_DOCS_MEDIA_BASE)
 * so heavy video/GIF binaries do not bloat the git repository.
 */
const DEFAULT_DEMO_MEDIA_BASE = 'https://orca.dev/whats-new'

function getMediaBase() {
  const configured = process.env.NEXT_PUBLIC_DOCS_MEDIA_BASE?.trim()
  return (configured || DEFAULT_DEMO_MEDIA_BASE).replace(/\/+$/, '')
}

function getClipBasename(src) {
  return src
    .split('/')
    .pop()
    .replace(/\.(gif|mp4|webm)$/i, '')
}

export function posterFor(src) {
  return `${getMediaBase()}/posters/${getClipBasename(src)}.jpg`
}

export function videoFor(src) {
  return `${getMediaBase()}/videos/${getClipBasename(src)}.mp4`
}
