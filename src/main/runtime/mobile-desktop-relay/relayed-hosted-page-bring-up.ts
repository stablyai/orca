import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { errorMessage } from '../../../shared/errors/error-message'
import type { RelayedClientAudience } from '../../../shared/remote-runtime/relay/relayed-client-audience'
import {
  RELAYED_BROWSER_PAGE_NO_WINDOW_CODE,
  RELAYED_BROWSER_PAGE_NOT_OPENED_CODE
} from '../../../shared/remote-runtime/relay/relayed-browser-page-refusal'
import type { MobileDesktopRelayHost, MobileDesktopRelayHosts } from './mobile-desktop-relay-hosts'
import { relayedRequestAsk, relayError, type RelayedRequestTags } from './mobile-desktop-relay-link'

// Inside the viewer's 30 s wait for a stream's first answer.
const PAGE_OPEN_TIMEOUT_MS = 20_000

const ScreencastTarget = lazyZodSchema(() =>
  z.looseObject({ page: z.string().min(1), worktree: z.string().min(1).optional() })
)
const ClientPlacedTabs = lazyZodSchema(() =>
  z.looseObject({
    tabs: z.array(
      z.looseObject({
        browserPageId: z.string().optional(),
        placement: z
          .looseObject({ kind: z.string(), browserHostClientId: z.string().optional() })
          .optional()
      })
    )
  })
)

type RelayedPageRefusal = { code: string; message: string }

/** Starts hosting that server's pages; null when this desktop can't show one. `ownPages`: for one
 *  already placed here, which the setting for new pages doesn't move. */
export type PrepareRelayedBrowserHost = (
  host: MobileDesktopRelayHost,
  options?: { ownPages?: boolean }
) => Promise<string | null>

export type RelayedPageCall = {
  environmentId: string
  request: { method: string; params?: unknown } & RelayedRequestTags
  audience: RelayedClientAudience
}

/** Opens the page a viewer asks to stream when this desktop should render it for that server but
 *  doesn't yet, as after a restart. Null lets the call be routed as usual. A background call opens
 *  the page only while its server already runs. */
export async function bringUpRelayedHostedPage(
  args: RelayedPageCall & {
    hosts: Pick<
      MobileDesktopRelayHosts,
      'resolve' | 'call' | 'hostsBrowserPage' | 'openHostedBrowserPage'
    >
    prepareBrowserHost?: PrepareRelayedBrowserHost
  }
): Promise<RelayedPageRefusal | null> {
  const { hosts, prepareBrowserHost, environmentId, request, audience } = args
  if (
    request.method !== 'browser.screencast' ||
    !prepareBrowserHost ||
    !hosts.openHostedBrowserPage
  ) {
    return null
  }
  const target = ScreencastTarget.safeParse(request.params)
  if (!target.success) {
    return null
  }
  const { page, worktree } = target.data
  const signal = AbortSignal.timeout(PAGE_OPEN_TIMEOUT_MS)
  if (!hosts.hostsBrowserPage(environmentId, page)) {
    if (!worktree) {
      return null
    }
    const { background, personAsked } = relayedRequestAsk(request)
    let host: MobileDesktopRelayHost | null
    try {
      host = await hosts.resolve(
        environmentId,
        request.method,
        undefined,
        background,
        audience,
        ...(personAsked ? [true] : [])
      )
    } catch (error) {
      return relayError(error, 'The server connection was reset.')
    }
    const placement =
      host && (await clientPlacement({ hosts, host, page, worktree, background, audience }))
    if (!host || !placement) {
      return null
    }
    try {
      const ownClientId = await prepareBrowserHost(host, { ownPages: true })
      if (!ownClientId) {
        return {
          code: RELAYED_BROWSER_PAGE_NO_WINDOW_CODE,
          message: 'The computer that shows this page has no Orca window open.'
        }
      }
      // Another computer renders it, so it never comes up here.
      if ((placement.browserHostClientId ?? ownClientId) !== ownClientId) {
        return null
      }
    } catch (error) {
      return notOpened(error)
    }
  }
  try {
    return (await hosts.openHostedBrowserPage(environmentId, page, signal)) ? null : notOpened()
  } catch (error) {
    return notOpened(error)
  }
}

/** Which client the server's own list places the page on; it streams any other page itself. */
async function clientPlacement(args: {
  hosts: Pick<MobileDesktopRelayHosts, 'call'>
  host: MobileDesktopRelayHost
  page: string
  worktree: string
  background: boolean
  audience: RelayedClientAudience
}): Promise<{ browserHostClientId?: string } | null> {
  const { hosts, host, page, worktree, background, audience } = args
  const listed = await hosts
    .call(host, 'session.tabs.list', { worktree }, { background, audience })
    .catch(() => null)
  const parsed = listed?.ok ? ClientPlacedTabs.safeParse(listed.result) : null
  const placement = parsed?.data?.tabs.find((tab) => tab.browserPageId === page)?.placement
  return placement?.kind === 'client' ? placement : null
}

function notOpened(error?: unknown): RelayedPageRefusal {
  console.warn(
    '[mobile-relay] a page this computer renders for its server did not open:',
    error === undefined ? 'no guest' : errorMessage(error)
  )
  return {
    code: RELAYED_BROWSER_PAGE_NOT_OPENED_CODE,
    message: 'The computer that shows this page could not open it.'
  }
}
