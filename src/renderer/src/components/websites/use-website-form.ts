import { useEffect, useState } from 'react'
import { openPluginPage } from '@/components/plugins/pages/plugin-pages'
import { useTranslate } from '@/i18n/use-translate'
import {
  loadPinnedWebsiteIdentity,
  type PinnedWebsiteIdentity
} from '@/lib/websites/pinned-website-identity'
import {
  closeWebsiteDialog,
  pinWebsite,
  savePinnedWebsiteChange,
  updatePinnedWebsite,
  type WebsiteDialogRequest
} from '@/lib/websites/pinned-websites'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  parsePinnedWebsiteAddress,
  pinnedWebsiteColor,
  pinnedWebsiteDisplayUrl,
  pinnedWebsiteNameFromUrl,
  websitePageKey,
  type PinnedWebsite,
  type PinnedWebsiteAddress
} from '#shared/browser/pinned-websites'

const TYPING_PAUSE_MS = 350
const NO_WEBSITES: readonly PinnedWebsite[] = []

export type WebsiteDraft = Omit<PinnedWebsite, 'id'>
/** What the person chose; everything left out follows the address. */
export type WebsiteChoices = Partial<
  Pick<PinnedWebsite, 'name' | 'icon' | 'customIconUrl' | 'color' | 'profileId' | 'links'>
>
type LoadedIdentity = PinnedWebsiteIdentity & { url: string }

/** The site's name and icon once typing pauses. A local address is never contacted before it is opened. */
function useWebsiteIdentity(address: PinnedWebsiteAddress, saved: PinnedWebsite | undefined) {
  const [loaded, setLoaded] = useState<LoadedIdentity | null>(null)
  const url =
    address.kind === 'ok' && !address.local && address.url !== saved?.url ? address.url : null
  useEffect(() => {
    if (!url) {
      return
    }
    let stale = false
    const timer = setTimeout(() => {
      void loadPinnedWebsiteIdentity(url).then((identity) => {
        if (!stale) {
          setLoaded({ ...identity, url })
        }
      })
    }, TYPING_PAUSE_MS)
    return () => {
      stale = true
      clearTimeout(timer)
    }
  }, [url])
  const identity = url !== null && loaded?.url === url ? loaded : null
  return { identity, looking: url !== null && identity === null }
}

/** The choices made, then what was saved, then what the site or its address says. */
function buildDraft(
  url: string,
  choices: WebsiteChoices,
  saved: PinnedWebsite | undefined,
  identity: PinnedWebsiteIdentity | null
): WebsiteDraft {
  const fallback: WebsiteDraft = {
    url,
    name: identity?.name ?? pinnedWebsiteNameFromUrl(url),
    icon: 'site',
    iconUrl: null,
    customIconUrl: null,
    color: pinnedWebsiteColor(url),
    profileId: null,
    links: 'orca'
  }
  return {
    ...fallback,
    ...saved,
    ...choices,
    url,
    iconUrl: saved?.url === url ? saved.iconUrl : (identity?.iconUrl ?? null)
  }
}

export function openPinnedWebsite(websiteId: string): void {
  closeWebsiteDialog()
  void openPluginPage(websitePageKey(websiteId))
}

export function useWebsiteForm(request: WebsiteDialogRequest) {
  const t = useTranslate()
  const sites = useAppStoreKey('settings', (settings) => settings?.pinnedWebsites) ?? NO_WEBSITES
  const editedId = request.kind === 'edit' ? request.websiteId : null
  // The form keeps what it opened with; the saved entry can gain an icon meanwhile.
  const [saved] = useState(() => sites.find((site) => site.id === editedId))
  const [text, setText] = useState(saved ? pinnedWebsiteDisplayUrl(saved.url) : '')
  const [choices, setChoices] = useState<WebsiteChoices>({})
  const [saving, setSaving] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)

  // Left as it opened, the field stands for the saved address; it shows no scheme, which may be http.
  const untouched = saved && text === pinnedWebsiteDisplayUrl(saved.url)
  const address = parsePinnedWebsiteAddress(untouched ? saved.url : text)
  const { identity, looking } = useWebsiteIdentity(address, saved)
  const duplicate =
    address.kind === 'ok'
      ? sites.find((site) => site.url === address.url && site.id !== editedId)
      : undefined
  const draft =
    address.kind === 'ok' && !duplicate ? buildDraft(address.url, choices, saved, identity) : null

  const save = async (site: WebsiteDraft): Promise<void> => {
    if (editedId) {
      await updatePinnedWebsite(editedId, site)
      closeWebsiteDialog()
      return
    }
    const pinned = await pinWebsite(site)
    openPinnedWebsite(pinned.id)
    // Enter never waits for the site, so its name and icon can still be on the way.
    if (looking) {
      const late = await loadPinnedWebsiteIdentity(pinned.url)
      savePinnedWebsiteChange(pinned.id, {
        ...(late.iconUrl ? { iconUrl: late.iconUrl } : {}),
        ...(late.name && choices.name === undefined ? { name: late.name } : {})
      })
    }
  }
  const submit = async (): Promise<void> => {
    if (!draft || saving) {
      return
    }
    setSaving(true)
    setFailure(null)
    try {
      await save({ ...draft, name: draft.name.trim() || pinnedWebsiteNameFromUrl(draft.url) })
    } catch (error) {
      console.error('[websites] could not save:', error)
      setFailure(t('websites.saveFailed', 'Couldn’t save your pinned websites. Try again.'))
      setSaving(false)
    }
  }
  return {
    sites,
    saved,
    text,
    address,
    identity,
    looking,
    duplicate,
    draft,
    saving,
    failure,
    submit,
    edit: (value: string): void => {
      setText(value)
      setFailure(null)
    },
    choose: (choice: WebsiteChoices): void => setChoices((current) => ({ ...current, ...choice }))
  }
}

export type WebsiteForm = ReturnType<typeof useWebsiteForm>
