import type { PluginComposerDecoration } from '../../../../shared/plugins/artifacts/plugin-theme-composer-decoration'

// A missing or invalid strip should take no space. Load once for the window, never per draft.
export function applyComposerDecoration(
  art: PluginComposerDecoration | undefined
): (() => void) | undefined {
  if (!art) {
    return undefined
  }
  const root = document.documentElement
  if (art.cornerUrl) {
    root.style.setProperty('--theme-composer-corner', `url(${JSON.stringify(art.cornerUrl)})`)
    root.dataset.themeComposerCorners = ''
  }
  const { url, spriteUrl } = art
  const image = url ? new Image() : null
  if (image && url) {
    image.onload = () => {
      root.style.setProperty('--theme-composer-strip', `url(${JSON.stringify(url)})`)
      if (spriteUrl) {
        root.style.setProperty('--theme-composer-sprite', `url(${JSON.stringify(spriteUrl)})`)
      }
      root.dataset.themeComposerDecoration = spriteUrl ? 'sprite' : 'strip'
    }
    image.src = url
  }
  return () => {
    if (image) {
      image.onload = null
    }
    delete root.dataset.themeComposerCorners
    delete root.dataset.themeComposerDecoration
    root.style.removeProperty('--theme-composer-corner')
    root.style.removeProperty('--theme-composer-strip')
    root.style.removeProperty('--theme-composer-sprite')
  }
}
