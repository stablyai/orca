import type { WorktreeDeepLinkOutcome } from '../../../shared/worktree-deep-link-outcome'

// orca://worktree?selector=<selector>[&server=<paired server>]: focus a worktree by any selector
// `orca worktree activate` takes; `server` is an id or name `--environment` takes.
export type WorktreeDeepLink = { selector: string; server?: string }

const MAX_SELECTOR_LENGTH = 1024
const MAX_SERVER_LENGTH = 256

export function parseWorktreeDeepLink(value: string): WorktreeDeepLink | null {
  let url: URL
  try {
    url = new URL(value.trim())
  } catch {
    return null
  }
  if (url.protocol !== 'orca:' || url.host !== 'worktree' || !/^\/?$/.test(url.pathname)) {
    return null
  }
  const selector = url.searchParams.get('selector')?.trim()
  const server = url.searchParams.get('server')?.trim()
  if (!selector || selector.length > MAX_SELECTOR_LENGTH) {
    return null
  }
  if (server && server.length > MAX_SERVER_LENGTH) {
    return null
  }
  return server ? { selector, server } : { selector }
}

export function formatWorktreeDeepLink({ selector, server }: WorktreeDeepLink): string {
  const link = `orca://worktree?selector=${encodeURIComponent(selector)}`
  return server ? `${link}&server=${encodeURIComponent(server)}` : link
}

type WorktreeFocuser = {
  canFocusManagedWorktree(): boolean
  focusManagedWorktree(selector: string): Promise<void>
}

/** Focuses the held link once a window can take it; the window explains a link that names no worktree here. */
export async function drainWorktreeDeepLink(
  deepLinks: { consumeWorktreeLink(): WorktreeDeepLink | null },
  runtime: WorktreeFocuser | null,
  report: (outcome: WorktreeDeepLinkOutcome) => void
): Promise<void> {
  if (!runtime?.canFocusManagedWorktree()) {
    return
  }
  const link = deepLinks.consumeWorktreeLink()
  if (!link) {
    return
  }
  if (link.server) {
    report({ kind: 'server', server: link.server, selector: link.selector })
    return
  }
  try {
    await runtime.focusManagedWorktree(link.selector)
  } catch (error) {
    console.warn('[deep-link] worktree link not opened', error)
    report({ kind: 'missing' })
  }
}
