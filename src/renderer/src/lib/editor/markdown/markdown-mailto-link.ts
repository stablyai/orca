import { isWebClientLocation } from '@/app-shell/platform/web-client-location'

export function isMailtoHref(href: string): boolean {
  return /^mailto:/i.test(href)
}

/** Opens an email link in the mail app; false in the web client, where the browser does that. */
export function openMailtoLink(href: string): boolean {
  const openMailto = window.api.shell.openMailto
  if (!openMailto || isWebClientLocation()) {
    return false
  }
  void openMailto(href).catch(() => undefined)
  return true
}

/** True when the clicked link was an email link, which needs no further routing. */
export function handleMailtoLinkClick(event: React.MouseEvent, href: string): boolean {
  if (!isMailtoHref(href)) {
    return false
  }
  if (openMailtoLink(href)) {
    event.preventDefault()
  }
  return true
}
