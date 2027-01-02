import { useEffect, useRef, useState } from 'react'
import { openPluginPage } from '@/components/plugins/pages/plugin-pages'
import {
  loadPinnedWebsiteIdentity,
  readWebsiteIconFile,
  type PinnedWebsiteIdentity
} from '@/lib/websites/pinned-website-identity'
import {
  closeWebsiteDialog,
  pinWebsite,
  pinnedWebsiteSaveFailure,
  savePinnedWebsiteIdentity,
  updatePinnedWebsite,
  useWebsiteDialogStore,
  type WebsiteDialogRequest
} from '@/lib/websites/pinned-websites'
import { appStoreActions } from '@/store/actions'
import {
  resolveProfileIdForNewWebsite,
  resolveVerifiedProfileIdForNewWebsite
} from '@/store/pinned-website-browsers'
import { hasCompleteBrowserProfilesForHost } from '@/store/slices/browser/hosts/browser-host-state'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import {
  parsePinnedWebsiteAddress,
  pinnedWebsiteColor,
  pinnedWebsiteNameFromUrl,
  websitePageKey,
  type PinnedWebsite,
  type PinnedWebsiteAddress
} from '#shared/browser/pinned-websites'

const TYPING_PAUSE_MS = 350
const NO_WEBSITES: readonly PinnedWebsite[] = []

export type WebsiteDraft = Omit<PinnedWebsite, 'id'>
/** What the person chose; everything left out follows the address. */
type WebsiteChoices = Partial<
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
  identity: PinnedWebsiteIdentity | null,
  defaultProfileId: string | null
): WebsiteDraft {
  const fallback: WebsiteDraft = {
    url,
    name: identity?.name ?? pinnedWebsiteNameFromUrl(url),
    icon: 'site',
    iconUrl: null,
    customIconUrl: null,
    color: pinnedWebsiteColor(url),
    profileId: defaultProfileId,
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

/** Only what this form changed, so a name or icon that arrived while it was open is kept. A new address always brings
 *  its own icon, even none, or the previous site's would stay. */
function changedFields(saved: PinnedWebsite, site: WebsiteDraft): Partial<WebsiteDraft> {
  return Object.fromEntries(
    Object.entries(site).filter(
      ([field, value]) =>
        Reflect.get(saved, field) !== value || (field === 'iconUrl' && site.url !== saved.url)
    )
  )
}

export function openPinnedWebsite(websiteId: string, session?: number): void {
  // Cancelled while it saved: the pin stays, but the person has moved on.
  if (!closeWebsiteDialog(session)) {
    return
  }
  void openPluginPage(websitePageKey(websiteId))
}

/** Reads a chosen image. Save waits for it, and an icon picked meanwhile stays picked. */
function useIconUpload(choose: (choice: WebsiteChoices) => void) {
  const [status, setStatus] = useState<'idle' | 'reading' | 'failed'>('idle')
  const latestUpload = useRef(0)
  const pickedSince = useRef(false)
  return {
    status,
    notePicked: (): void => {
      pickedSince.current = true
    },
    upload: async (file: File): Promise<void> => {
      const upload = ++latestUpload.current
      pickedSince.current = false
      setStatus('reading')
      const customIconUrl = await readWebsiteIconFile(file)
      if (upload !== latestUpload.current) {
        return
      }
      setStatus(customIconUrl ? 'idle' : 'failed')
      if (customIconUrl) {
        choose({ customIconUrl, ...(pickedSince.current ? {} : { icon: 'custom' }) })
      }
    }
  }
}

export function useWebsiteForm(request: WebsiteDialogRequest) {
  const sites = useAppStoreKey('settings', (settings) => settings?.pinnedWebsites) ?? NO_WEBSITES
  const localProfilesLoaded = useAppStoreFields(
    ['browserSessionProfilesByHostId', 'browserSessionProfilesCompleteByHostId'],
    (state) => hasCompleteBrowserProfilesForHost(state, LOCAL_EXECUTION_HOST_ID)
  )
  useEffect(() => {
    if (!localProfilesLoaded) {
      void appStoreActions.fetchBrowserSessionProfiles(LOCAL_EXECUTION_HOST_ID)
    }
  }, [localProfilesLoaded])
  const defaultProfileId = useAppStoreFields(
    ['settings', 'browserSessionProfilesByHostId', 'browserSessionProfilesCompleteByHostId'],
    resolveProfileIdForNewWebsite
  )
  const editedId = request.kind === 'edit' ? request.websiteId : null
  // The form keeps what it opened with; the saved entry can gain an icon meanwhile.
  const [saved] = useState(() => sites.find((site) => site.id === editedId))
  const [text, setText] = useState(saved?.url ?? '')
  const [choices, setChoices] = useState<WebsiteChoices>({})
  const [saving, setSaving] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)

  const address = parsePinnedWebsiteAddress(text)
  const { identity, looking } = useWebsiteIdentity(address, saved)
  const duplicate =
    address.kind === 'ok'
      ? sites.find((site) => site.url === address.url && site.id !== editedId)
      : undefined
  const draft =
    address.kind === 'ok' && !duplicate
      ? buildDraft(address.url, choices, saved, identity, defaultProfileId)
      : null

  const choose = (choice: WebsiteChoices): void =>
    setChoices((current) => ({ ...current, ...choice }))
  const iconUpload = useIconUpload(choose)

  const save = async (site: WebsiteDraft, session: number): Promise<void> => {
    if (saved) {
      await updatePinnedWebsite(saved.id, changedFields(saved, site))
      closeWebsiteDialog(session)
      return
    }
    const profileId =
      choices.profileId !== undefined
        ? site.profileId
        : await resolveVerifiedProfileIdForNewWebsite()
    const pinned = await pinWebsite({ ...site, profileId })
    openPinnedWebsite(pinned.id, session)
    // Enter never waits for the site, so its name and icon can still be on the way.
    if (looking) {
      const late = await loadPinnedWebsiteIdentity(pinned.url)
      savePinnedWebsiteIdentity(pinned, late, choices.name === undefined)
    }
  }
  const ready = draft !== null && !saving && iconUpload.status !== 'reading'
  const submit = async (): Promise<void> => {
    if (!draft || !ready) {
      return
    }
    setSaving(true)
    setFailure(null)
    try {
      await save(
        { ...draft, name: draft.name.trim() || pinnedWebsiteNameFromUrl(draft.url) },
        useWebsiteDialogStore.getState().session
      )
    } catch (error) {
      console.error('[websites] could not save:', error)
      setFailure(pinnedWebsiteSaveFailure(error))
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
    ready,
    iconUpload,
    failure,
    submit,
    edit: (value: string): void => {
      setText(value)
      setFailure(null)
    },
    choose
  }
}

export type WebsiteForm = ReturnType<typeof useWebsiteForm>
