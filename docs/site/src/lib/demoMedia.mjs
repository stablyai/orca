/**
 * Demo animations resolve from Cloudflare R2 (https://media.orca.dev/docs by default,
 * overridable via NEXT_PUBLIC_DOCS_MEDIA_BASE) so heavy video binaries stay out of git.
 */
const DEFAULT_DEMO_MEDIA_BASE = 'https://media.orca.dev/docs'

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
