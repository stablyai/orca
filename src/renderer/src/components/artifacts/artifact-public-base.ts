export function publicAssetBase(value: string): string | null {
  if (!value.trim()) {
    return ''
  }
  try {
    const url = new URL(value)
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
      return null
    }
    if (!url.pathname.endsWith('/')) {
      url.pathname += '/'
    }
    return url.href
  } catch {
    return null
  }
}

// A base URL would otherwise send same-page fragment links to the external site.
export function withPublicBase(content: string, offset: number, base: string): string {
  const href = base.replaceAll('&', '&amp;').replaceAll('"', '&quot;')
  const tag = `<base href="${href}"><script>document.addEventListener("click",function(e){if(e.defaultPrevented||e.button||e.metaKey||e.ctrlKey||e.shiftKey||e.altKey)return;const a=e.target.closest?.('a[href^="#"]');if(a){e.preventDefault();location.hash=a.getAttribute("href");if(!location.hash)scrollTo(0,0)}})</script>`
  return content.slice(0, offset) + tag + content.slice(offset)
}
