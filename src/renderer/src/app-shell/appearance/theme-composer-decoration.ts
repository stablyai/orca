import type { PluginComposerDecoration } from '../../../../shared/plugins/artifacts/plugin-theme-composer-decoration'

// A missing or invalid strip should take no space. Load once for the window, never per draft.
export function applyComposerDecoration(
  art: PluginComposerDecoration | undefined
): (() => void) | undefined {
  if (!art) {
    return undefined
  }
  const root = document.documentElement
  const image = new Image()
  image.onload = () => {
    root.style.setProperty('--theme-composer-strip', `url(${JSON.stringify(art.url)})`)
    if (art.spriteUrl) {
      root.style.setProperty('--theme-composer-sprite', `url(${JSON.stringify(art.spriteUrl)})`)
    }
    root.dataset.themeComposerDecoration = art.spriteUrl ? 'sprite' : 'strip'
  }
  image.src = art.url
  return () => {
    image.onload = null
    delete root.dataset.themeComposerDecoration
    root.style.removeProperty('--theme-composer-strip')
    root.style.removeProperty('--theme-composer-sprite')
  }
}
