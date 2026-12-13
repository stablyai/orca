import type { HttpLinkSourceOwner } from '@/lib/browser/navigation/http-link-routing'
import { resolveLocalhostHttpLinkDisplayUrl } from '@/lib/browser/navigation/http-link-localhost-route'
import { useAppStore } from '@/store'

export async function formatTerminalUrlTooltip(
  url: string,
  openLinkHint: string,
  sourceOwner: HttpLinkSourceOwner
): Promise<string | null> {
  const labeledUrl = await resolveLocalhostHttpLinkDisplayUrl(
    url,
    useAppStore.getState(),
    sourceOwner
  )
  if (!labeledUrl) {
    return null
  }
  try {
    const originalHost = new URL(url).host
    return `${labeledUrl} (${originalHost}; ${openLinkHint})`
  } catch {
    return `${labeledUrl} (${openLinkHint})`
  }
}
