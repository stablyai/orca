import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'

/** The link to open, or null unless it is a plain https web address with no sign-in details in it. */
export function checkedHttpsUrl(value: string | null | undefined): string | null {
  if (!value || !URL.canParse(value)) {
    return null
  }
  const url = new URL(value)
  return url.protocol === 'https:' && !url.username && !url.password ? url.href : null
}

/** In the system browser: the workspace browser is hidden outside Agents. */
export function openCheckedUrl(value: string): void {
  const url = checkedHttpsUrl(value)
  if (url) {
    openAppHttpLink(url, { destination: 'system' })
  }
}
