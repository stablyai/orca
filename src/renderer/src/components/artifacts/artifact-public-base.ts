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
export function publicBaseTag(base: string): string {
  const href = base.replaceAll('&', '&amp;').replaceAll('"', '&quot;')
  return `<base href="${href}"><script>document.addEventListener("click",function(e){if(e.defaultPrevented||e.button||e.metaKey||e.ctrlKey||e.shiftKey||e.altKey)return;const a=e.target.closest?.('a[href^="#"]');if(a){e.preventDefault();location.hash=a.getAttribute("href");if(!location.hash)scrollTo(0,0)}})</script>`
}

// A data: stylesheet has no directory against which the browser can resolve missing files.
export function publicCssUrl(ref: string, parent: string, base: string): string {
  if (!base || !parent || !ref || /^(?:#|[a-z][\w+.-]*:)|\\/i.test(ref)) {
    return ref
  }
  try {
    const file = new URL(parent.split('/').map(encodeURIComponent).join('/'), base)
    const url = new URL(ref, file)
    if (url.protocol !== 'https:' || url.origin !== file.origin) {
      return ref
    }
    return url.href.replaceAll("'", '%27').replaceAll('(', '%28').replaceAll(')', '%29')
  } catch {
    return ref
  }
}
