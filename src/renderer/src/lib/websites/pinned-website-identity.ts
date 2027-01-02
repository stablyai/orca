import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import {
  MAX_PINNED_WEBSITE_NAME_LENGTH,
  pinnedWebsiteIconUrl
} from '#shared/browser/pinned-websites'

export type PinnedWebsiteIdentity = {
  reached: boolean
  name: string | null
  iconUrl: string | null
}

const ICON_PX = 64

/** Inline icons are redrawn small, since they are saved with the settings; web addresses stay as they are. */
export async function savableWebsiteIcon(iconUrl: string | null): Promise<string | null> {
  if (!iconUrl?.startsWith('data:')) {
    return pinnedWebsiteIconUrl(iconUrl)
  }
  try {
    const image = new Image()
    image.src = iconUrl
    await image.decode()
    const canvas = document.createElement('canvas')
    canvas.width = ICON_PX
    canvas.height = ICON_PX
    const context = canvas.getContext('2d')
    if (!context) {
      return null
    }
    // An SVG without its own size reports 0.
    const width = image.naturalWidth || ICON_PX
    const height = image.naturalHeight || ICON_PX
    const scale = Math.min(ICON_PX / width, ICON_PX / height)
    context.drawImage(
      image,
      (ICON_PX - width * scale) / 2,
      (ICON_PX - height * scale) / 2,
      width * scale,
      height * scale
    )
    return pinnedWebsiteIconUrl(canvas.toDataURL('image/png'))
  } catch {
    return null
  }
}

const MAX_ICON_FILE_BYTES = 10 * 1024 * 1024
export const WEBSITE_ICON_FILE_TYPES =
  'image/png,image/jpeg,image/webp,image/gif,image/avif,image/svg+xml,image/x-icon,image/vnd.microsoft.icon'

/** An image file as an icon: redrawn as a small PNG, so nothing in an SVG is kept. Null when it can't be read. */
export async function readWebsiteIconFile(file: File): Promise<string | null> {
  if (!file.type.startsWith('image/') || file.size > MAX_ICON_FILE_BYTES) {
    return null
  }
  const dataUrl = await new Promise<string | null>((resolve) => {
    const reader = new FileReader()
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : null)
    reader.onerror = () => resolve(null)
    reader.readAsDataURL(file)
  })
  return dataUrl ? savableWebsiteIcon(dataUrl) : null
}

/** What the site says about itself, through the link preview: no cookies, and never a private address. */
export async function loadPinnedWebsiteIdentity(url: string): Promise<PinnedWebsiteIdentity> {
  const preview = await callRuntimeRpc(
    { kind: 'local' },
    'linkPreview.get',
    { url },
    { timeoutMs: 15_000 }
  ).then(
    (result) => (result.kind === 'page' ? result.preview : null),
    () => null
  )
  return {
    reached: preview !== null,
    name: preview?.siteName?.trim().slice(0, MAX_PINNED_WEBSITE_NAME_LENGTH) || null,
    iconUrl: await savableWebsiteIcon(preview?.faviconDataUrl ?? null)
  }
}
