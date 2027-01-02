import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import {
  pinnedWebsiteColor,
  pinnedWebsiteNameFromUrl,
  type PinnedWebsite
} from '#shared/browser/pinned-websites'
import { loadPinnedWebsiteIdentity, savableWebsiteIcon } from './pinned-website-identity'
import {
  openWebsiteDialog,
  pinWebsite,
  pinnedWebsiteSaveFailure,
  readPinnedWebsites,
  savePinnedWebsiteIdentity
} from './pinned-websites'
import { openWebsitePage } from './website-page-access'
import { resolveVerifiedProfileIdForNewWebsite } from '@/store/pinned-website-browsers'

const defaultsFor = (url: string, profileId: string | null): Omit<PinnedWebsite, 'id'> => ({
  url,
  name: pinnedWebsiteNameFromUrl(url),
  icon: 'site',
  iconUrl: null,
  customIconUrl: null,
  color: pinnedWebsiteColor(url),
  profileId,
  links: 'orca'
})

const reportFailure = (error: unknown): void => {
  console.error('[websites] could not pin:', error)
  toast.error(pinnedWebsiteSaveFailure(error))
}

/** Pins an address that already passed the address rule, with no form. Its name and icon follow. */
async function pinAddress(url: string, known: Partial<PinnedWebsite> = {}): Promise<PinnedWebsite> {
  const existing = readPinnedWebsites().find((site) => site.url === url)
  if (existing) {
    return existing
  }
  const profileId =
    known.profileId !== undefined ? known.profileId : await resolveVerifiedProfileIdForNewWebsite()
  const pinned = await pinWebsite({ ...defaultsFor(url, profileId), ...known, profileId })
  void loadPinnedWebsiteIdentity(url).then((identity) =>
    savePinnedWebsiteIdentity(pinned, identity, known.name === undefined)
  )
  return pinned
}

export async function pinAndOpenAddress(url: string): Promise<void> {
  try {
    await openWebsitePage((await pinAddress(url)).id)
  } catch (error) {
    reportFailure(error)
  }
}

/** From a browser tab: the person stays on it, and is already signed in, as the two share logins. */
export async function pinBrowserTab(tab: {
  url: string
  faviconUrl: string | null
  name?: string
  profileId: string | null
}): Promise<void> {
  try {
    const { id, name } = await pinAddress(tab.url, {
      iconUrl: await savableWebsiteIcon(tab.faviconUrl),
      ...(tab.name?.trim() ? { name: tab.name.trim() } : {}),
      profileId: tab.profileId === 'default' ? null : tab.profileId,
      signInGuideSeen: true
    })
    toast(translate('websites.pinned', 'Pinned {{name}}', { name }), {
      action: {
        label: translate('websites.open', 'Open'),
        onClick: () => void openWebsitePage(id)
      },
      cancel: {
        label: translate('websites.editShort', 'Edit'),
        onClick: () => openWebsiteDialog({ kind: 'edit', websiteId: id })
      }
    })
  } catch (error) {
    reportFailure(error)
  }
}
