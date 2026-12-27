import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server.browser'
import { AgentTypeIcon } from '@/components/agent/icons/agent-type-icon'
import { ProviderIcon } from '@/components/status-bar/usage/provider-usage-labels'

const icons = new Map<string, Promise<string | null>>()

/** Rasterize Orca's own icon components so the native helper uses the same glyphs. */
export function notchHudIcon(kind: 'agent' | 'provider', id: string): Promise<string | null> {
  if (id.length > 128) {
    return Promise.resolve(null)
  }
  const key = `${kind}:${id}`
  const existing = icons.get(key)
  if (existing) {
    return existing
  }
  const promise = renderIcon(kind, id).catch(() => null)
  if (icons.size >= 128) {
    const oldest = icons.keys().next().value
    if (oldest !== undefined) {
      icons.delete(oldest)
    }
  }
  icons.set(key, promise)
  return promise
}

async function renderIcon(kind: 'agent' | 'provider', id: string): Promise<string | null> {
  const element =
    kind === 'provider'
      ? createElement(ProviderIcon, { provider: id, size: 48 })
      : createElement(AgentTypeIcon, { agentType: id, size: 48 })
  const html = renderToStaticMarkup(element)
  const doc = new DOMParser().parseFromString(html, 'text/html')
  const svg = doc.querySelector('svg')
  const img = doc.querySelector('img')
  let source: string
  if (svg) {
    svg.setAttribute('xmlns', 'http://www.w3.org/2000/svg')
    svg.setAttribute('style', 'color: #ffffff')
    source = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg.outerHTML)}`
  } else if (img) {
    const raw = img.getAttribute('src')
    if (!raw) {
      return null
    }
    if (raw.length > 262_144) {
      return null
    }
    if (/^data:image\/(?:png|svg\+xml)[;,]/i.test(raw)) {
      source = raw
    } else {
      const url = new URL(raw, window.location.href)
      const base = new URL('.', window.location.href)
      if (
        url.origin !== window.location.origin ||
        (url.protocol === 'file:' && !url.pathname.startsWith(base.pathname))
      ) {
        return null
      }
      source = url.href
    }
  } else {
    return null
  }
  const image = new Image()
  image.decoding = 'async'
  const loaded = new Promise<boolean>((resolve) => {
    image.onload = () => resolve(true)
    image.onerror = () => resolve(false)
  })
  image.src = source
  if (!(await loaded)) {
    return null
  }
  const canvas = document.createElement('canvas')
  canvas.width = 48
  canvas.height = 48
  const context = canvas.getContext('2d')
  if (!context) {
    return null
  }
  context.drawImage(image, 0, 0, 48, 48)
  return canvas.toDataURL('image/png').split(',')[1] ?? null
}
