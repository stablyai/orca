import { Globe, Pin } from 'lucide-react'
import { canPinWebsites } from '@/lib/websites/website-page-access'
import { pinAndOpenAddress } from '@/lib/websites/pin-website-address'
import { readPinnedWebsites } from '@/lib/websites/pinned-websites'
import { parsePinnedWebsiteAddress, pinnedWebsiteHost } from '#shared/browser/pinned-websites'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import {
  classifyExplicitUrl,
  classifyHostUrl
} from '@/components/tab-bar/create-entry/tab-create-entry-url-classification'
import { isCmdJPaletteQueryTooLarge } from './palette-results'
import { getBrowserWorkspaceActionAvailability } from './quick-action-context'
import { runBrowserWorkspaceAction, type CmdJQuickAction } from './quick-actions'

export const BROWSER_NAVIGATION_ACTION_ID = 'navigate-to-url'
const PIN_WEBSITE_ACTION_ID = 'pin-website-address'

/** The rows that act on an address typed into Search; they stay together above other results. */
export const isTypedAddressActionId = (id: string): boolean =>
  id === BROWSER_NAVIGATION_ACTION_ID || id === PIN_WEBSITE_ACTION_ID

/** Pins the typed address with no form; nothing for one already pinned, which Search lists itself. */
export function buildPinWebsiteAddressAction(
  query: string,
  t: Translate = translate
): CmdJQuickAction | null {
  const input = query.trim()
  if (!canPinWebsites() || isCmdJPaletteQueryTooLarge(input)) {
    return null
  }
  const target =
    classifyExplicitUrl(input, t) ?? classifyHostUrl(input, { requireListedDomain: true }, t)
  const address =
    target && target.kind !== 'blocked' && target.kind !== 'file-url'
      ? parsePinnedWebsiteAddress(target.url)
      : null
  if (address?.kind !== 'ok' || readPinnedWebsites().some((site) => site.url === address.url)) {
    return null
  }
  return {
    id: PIN_WEBSITE_ACTION_ID,
    kind: 'action',
    title: t('websites.pinHost', 'Pin {{host}} to app rail', {
      host: pinnedWebsiteHost(address.url)
    }),
    description: t('websites.pinHostDescription', 'Open it from any workspace'),
    icon: Pin,
    verbKeywords: [],
    sourceQuery: input,
    isAvailable: () => ({ available: true }),
    run: async () => {
      void pinAndOpenAddress(address.url)
      return { status: 'ok' }
    }
  }
}

export function buildCmdJBrowserNavigationAction(
  query: string,
  t: Translate = translate
): CmdJQuickAction | null {
  const input = query.trim()
  if (!input || isCmdJPaletteQueryTooLarge(input)) {
    return null
  }
  // Why listed domains only: Cmd+J has no file rows to outrank a dotted name such as `App.vue`.
  const target =
    classifyExplicitUrl(input, t) ?? classifyHostUrl(input, { requireListedDomain: true }, t)
  if (!target || target.kind === 'blocked') {
    return null
  }
  const destination =
    target.kind === 'file-url'
      ? { filePath: target.filePath, ...(target.hash ? { hash: target.hash } : {}) }
      : target.url
  return {
    id: BROWSER_NAVIGATION_ACTION_ID,
    kind: 'action',
    title: t('worktreeJumpPalette.goToWebsite', 'Go to {{value0}}', { value0: input }),
    description: t('worktreeJumpPalette.openWebsiteInNewTab', 'Open in a new browser tab'),
    icon: Globe,
    verbKeywords: [],
    sourceQuery: input,
    isAvailable: getBrowserWorkspaceActionAvailability,
    run: (context) =>
      runBrowserWorkspaceAction(context, (groupId) => context.openBrowserUrl(groupId, destination))
  }
}
