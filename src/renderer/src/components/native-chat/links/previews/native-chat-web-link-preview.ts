import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { runtimeTargetForOwnerEnvironment } from '@/runtime/rpc/targets/runtime-client-target'
import {
  linkPreviewSize,
  type LinkPreview,
  type LinkPreviewResult
} from '../../../../../../shared/browser/link-preview'
import { parseLinearIssueUrlIntent } from '#shared/linear/links'
import { toSafeDisplayLine } from '#shared/text/display-text-safety'
import { createHoverPreviewCache } from './native-chat-hover-preview-cache'

const previews = createHoverPreviewCache<LinkPreview>({
  freshMs: 10 * 60_000,
  maxEntries: 200,
  // Preview images are kept as data URLs; bound their total, not just their count.
  budget: { maxBytes: 20 * 1024 * 1024, sizeOf: linkPreviewSize }
})

// Hosts only reachable on the user's own network never get a card; main refuses them anyway.
const PRIVATE_SUFFIXES = ['.localhost', '.local', '.internal', '.lan', '.home.arpa']

/** The http(s) URL a hover card may preview, without its fragment; null for anything else. */
export function previewableWebUrl(href: string | undefined): string | null {
  if (!href) {
    return null
  }
  let url: URL
  try {
    url = new URL(href)
  } catch {
    return null
  }
  const host = url.hostname.toLowerCase().replace(/\.$/, '')
  if (
    (url.protocol !== 'https:' && url.protocol !== 'http:') ||
    url.username ||
    url.password ||
    !host.includes('.') ||
    /^[\d.]+$/.test(host) ||
    host.startsWith('[') ||
    PRIVATE_SUFFIXES.some((suffix) => host.endsWith(suffix))
  ) {
    return null
  }
  url.hash = ''
  return url.toString()
}

function cacheKey(url: string, runtimeEnvironmentId: string | null): string {
  return `${runtimeEnvironmentId ?? 'local'}:${url}`
}

/** A Linear issue as its URL names it: the signed-out page only ever says "Linear". */
function linearIssuePreview(url: string): LinkPreview | null {
  const issue = parseLinearIssueUrlIntent(url)
  if (!issue) {
    return null
  }
  const { hostname, pathname } = new URL(url)
  let title = ''
  try {
    const slug = decodeURIComponent(pathname.split('/')[4] ?? '')
    const words = toSafeDisplayLine(slug.replaceAll('-', ' '))
    title = Array.from(words).slice(0, 200).join('')
  } catch {
    // A malformed title leaves the key.
  }
  const visible = /[^\s\u2800\p{Default_Ignorable_Code_Point}]/u.test(title)
  return {
    url,
    title: visible ? title.charAt(0).toUpperCase() + title.slice(1) : issue.identifier,
    description: null,
    siteName: visible ? `${hostname} · ${issue.identifier}` : null,
    imageDataUrl: null,
    faviconDataUrl: null
  }
}

async function fetchWebLinkPreview(
  url: string,
  runtimeEnvironmentId: string | null,
  expire: () => void
): Promise<LinkPreview | null> {
  const linearIssue = linearIssuePreview(url)
  if (linearIssue) {
    return linearIssue
  }
  // A chat on a runtime environment previews from that host, like its GitHub lookups.
  const target = runtimeTargetForOwnerEnvironment(runtimeEnvironmentId)
  const result = await callRuntimeRpc(
    target,
    'linkPreview.get',
    { url },
    { timeoutMs: 15_000 }
  ).catch((error: unknown): LinkPreviewResult => {
    // Unavailable keeps a half-loaded page's title on screen while the web client's server is out of reach.
    if (target.kind === 'local' && isWebClientLocation()) {
      return { kind: 'unavailable' }
    }
    throw error
  })
  if (result.retryable) {
    expire()
  }
  return result.kind === 'page' ? result.preview : null
}

export function readCachedWebLinkPreview(
  url: string,
  runtimeEnvironmentId: string | null
): LinkPreview | null {
  return previews.read(cacheKey(url, runtimeEnvironmentId))
}

export function loadWebLinkPreview(
  url: string,
  runtimeEnvironmentId: string | null
): Promise<LinkPreview | null> {
  return previews.load(cacheKey(url, runtimeEnvironmentId), (expire) =>
    fetchWebLinkPreview(url, runtimeEnvironmentId, expire)
  )
}
