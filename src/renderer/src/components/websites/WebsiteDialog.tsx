import { useEffect, useId, useState } from 'react'
import { Globe, Pencil } from 'lucide-react'
import { openPluginPage } from '@/components/plugins/pages/plugin-pages'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { DialogCancel, DialogDisclosure, DialogError } from '@/components/ui/dialog-parts'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { translateBrowserSessionProfileLabel } from '@/lib/browser/profiles/browser-session-profile-label'
import { cn } from '@/lib/class-names'
import { appStoreActions } from '@/store/actions'
import { useAppStoreEntry, useAppStoreKey } from '@/store/use-app-store-keys'
import {
  MAX_PINNED_WEBSITE_NAME_LENGTH,
  parsePinnedWebsiteAddress,
  pinnedWebsiteColor,
  pinnedWebsiteDisplayUrl,
  pinnedWebsiteNameFromUrl,
  websitePageKey,
  type PinnedWebsite,
  type PinnedWebsiteAddress
} from '#shared/browser/pinned-websites'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { loadPinnedWebsiteIdentity, type PinnedWebsiteIdentity } from './pinned-website-identity'
import {
  closeWebsiteDialog,
  pinWebsite,
  savePinnedWebsiteChange,
  updatePinnedWebsite,
  useWebsiteDialogStore,
  type WebsiteDialogRequest
} from './pinned-website-store'
import { HistorySuggestions, IconChoices } from './WebsiteDialogParts'
import { WebsiteIcon } from './WebsiteIcon'

const TYPING_PAUSE_MS = 350
const NO_WEBSITES: readonly PinnedWebsite[] = []

/** What the person chose; everything left out follows the address. */
type Choices = Partial<Pick<PinnedWebsite, 'name' | 'icon' | 'color' | 'profileId' | 'links'>>
type LoadedIdentity = PinnedWebsiteIdentity & { url: string }

function addressProblem(address: PinnedWebsiteAddress, t: Translate): string | null {
  switch (address.kind) {
    case 'not-address':
      return t('websites.address.invalid', 'Enter a website address, like linear.app.')
    case 'blocked-scheme':
      return t(
        'websites.address.blockedScheme',
        'Only web addresses can be pinned. This one starts with “{{scheme}}:”.',
        { scheme: address.scheme }
      )
    case 'credentials':
      return t(
        'websites.address.credentials',
        'Remove the username and password from this address.'
      )
    case 'insecure':
      return t('websites.address.insecure', 'This address isn’t secure.')
    case 'empty':
    case 'ok':
      return null
  }
}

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

function WebsiteForm({ request }: { request: WebsiteDialogRequest }): React.JSX.Element {
  const t = useTranslate()
  const ids = {
    address: useId(),
    message: useId(),
    name: useId(),
    profile: useId(),
    links: useId()
  }
  const sites = useAppStoreKey('settings', (settings) => settings?.pinnedWebsites) ?? NO_WEBSITES
  const profiles = useAppStoreEntry('browserSessionProfilesByHostId', LOCAL_EXECUTION_HOST_ID)
  const editedId = request.kind === 'edit' ? request.websiteId : null
  // The form keeps what it opened with; the saved entry can gain an icon meanwhile.
  const [saved] = useState(() => sites.find((site) => site.id === editedId))
  const [text, setText] = useState(saved ? pinnedWebsiteDisplayUrl(saved.url) : '')
  const [choices, setChoices] = useState<Choices>({})
  const [optionsOpen, setOptionsOpen] = useState(saved !== undefined)
  const [saving, setSaving] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)

  useEffect(() => {
    if (!profiles?.length) {
      void appStoreActions.fetchBrowserSessionProfiles(LOCAL_EXECUTION_HOST_ID)
    }
  }, [profiles?.length])

  const typed = parsePinnedWebsiteAddress(text)
  // An http site kept as it was saved: the field shows no scheme.
  const address: PinnedWebsiteAddress =
    saved && text === pinnedWebsiteDisplayUrl(saved.url)
      ? parsePinnedWebsiteAddress(saved.url)
      : typed
  const { identity, looking } = useWebsiteIdentity(address, saved)
  const problem = addressProblem(address, t)
  const duplicate =
    address.kind === 'ok'
      ? sites.find((site) => site.url === address.url && site.id !== editedId)
      : undefined
  const ready = address.kind === 'ok' && !duplicate
  const sameAddress = ready && address.url === saved?.url

  const draft: Omit<PinnedWebsite, 'id'> | null = ready
    ? {
        url: address.url,
        name:
          choices.name ?? saved?.name ?? identity?.name ?? pinnedWebsiteNameFromUrl(address.url),
        icon: choices.icon ?? saved?.icon ?? 'site',
        iconUrl: sameAddress ? saved.iconUrl : (identity?.iconUrl ?? null),
        color: choices.color ?? saved?.color ?? pinnedWebsiteColor(address.url),
        profileId: choices.profileId === undefined ? (saved?.profileId ?? null) : choices.profileId,
        links: choices.links ?? saved?.links ?? 'orca',
        ...(saved?.signInGuideSeen ? { signInGuideSeen: true as const } : {})
      }
    : null

  const choose = (choice: Choices): void => setChoices((current) => ({ ...current, ...choice }))
  const edit = (value: string): void => {
    setText(value)
    setFailure(null)
  }
  const openSite = (websiteId: string): void => {
    closeWebsiteDialog()
    void openPluginPage(websitePageKey(websiteId))
  }

  const submit = async (): Promise<void> => {
    if (!draft || saving) {
      return
    }
    setSaving(true)
    setFailure(null)
    const site = { ...draft, name: draft.name.trim() || pinnedWebsiteNameFromUrl(draft.url) }
    try {
      if (editedId) {
        await updatePinnedWebsite(editedId, site)
        closeWebsiteDialog()
        return
      }
      const pinned = await pinWebsite(site)
      openSite(pinned.id)
      // Enter never waits for the site, so its name and icon can still be on the way.
      if (looking) {
        const late = await loadPinnedWebsiteIdentity(pinned.url)
        savePinnedWebsiteChange(pinned.id, {
          ...(late.iconUrl ? { iconUrl: late.iconUrl } : {}),
          ...(late.name && choices.name === undefined ? { name: late.name } : {})
        })
      }
    } catch (error) {
      console.error('[websites] could not save:', error)
      setFailure(t('websites.saveFailed', 'Couldn’t save your pinned websites. Try again.'))
      setSaving(false)
    }
  }

  const message = problem ? (
    <p id={ids.message} role="alert" className="text-xs text-destructive">
      {problem}
      {address.kind === 'insecure' ? (
        <>
          {' '}
          <Button
            type="button"
            variant="link-underlined"
            className="h-auto p-0 text-xs"
            onClick={() => edit(address.httpsUrl)}
          >
            {t('websites.address.useHttps', 'Use https instead')}
          </Button>
        </>
      ) : null}
    </p>
  ) : duplicate ? (
    <p id={ids.message} role="alert" className="text-xs text-status-warning-text">
      {t('websites.address.duplicate', '{{name}} is already pinned.', { name: duplicate.name })}{' '}
      <Button
        type="button"
        variant="link-underlined"
        className="h-auto p-0 text-xs"
        onClick={() => openSite(duplicate.id)}
      >
        {t('websites.address.openIt', 'Open it')}
      </Button>
    </p>
  ) : null

  const note =
    address.kind !== 'ok'
      ? null
      : address.local
        ? t(
            'websites.note.local',
            'Opens on this computer. Its icon appears after your first visit.'
          )
        : identity && !identity.reached
          ? t(
              'websites.note.unreached',
              'Orca couldn’t look this site up. You can still pin it: it may need a login or your VPN.'
            )
          : saved
            ? null
            : t(
                'websites.note.signIn',
                'Next, sign in on the page or import your login from another browser.'
              )

  const ownProfiles =
    profiles?.filter((profile) => !profile.owner && profile.id !== 'default') ?? []

  return (
    <form
      className="contents"
      onSubmit={(event) => {
        event.preventDefault()
        void submit()
      }}
    >
      <DialogHeader>
        <DialogTitle>
          {saved
            ? t('websites.editTitle', 'Edit website')
            : t('websites.pinTitle', 'Pin a website')}
        </DialogTitle>
        {saved ? null : (
          <DialogDescription>
            {t('websites.pinDescription', 'Keep any site one click away, from every workspace.')}
          </DialogDescription>
        )}
      </DialogHeader>

      <div className="flex flex-col gap-1.5">
        <Label htmlFor={ids.address} variant="dialog-field" className={saved ? '' : 'sr-only'}>
          {t('websites.address.label', 'Address')}
        </Label>
        <div className="relative">
          <Globe
            aria-hidden
            className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
          />
          <Input
            id={ids.address}
            autoFocus
            inset="leadingIcon"
            inputMode="url"
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            value={text}
            onChange={(event) => edit(event.target.value)}
            placeholder={t('websites.address.placeholder', 'Paste a link or type an address')}
            aria-invalid={problem ? true : undefined}
            aria-describedby={message ? ids.message : undefined}
          />
        </div>
        {message}
      </div>

      {address.kind === 'empty' ? (
        <HistorySuggestions pinned={sites} onPick={edit} />
      ) : draft ? (
        <>
          <div className="flex items-center gap-3 rounded-lg border border-border bg-muted/40 p-3">
            <div className="flex size-11 shrink-0 items-center justify-center rounded-lg border border-border bg-background">
              <WebsiteIcon
                site={draft}
                size={26}
                className={cn(looking && 'motion-safe:animate-pulse')}
              />
            </div>
            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
              <Label htmlFor={ids.name} className="sr-only">
                {t('websites.name', 'Name')}
              </Label>
              <Input
                id={ids.name}
                surface="embedded"
                className="font-medium"
                maxLength={MAX_PINNED_WEBSITE_NAME_LENGTH}
                value={draft.name}
                onChange={(event) => choose({ name: event.target.value })}
              />
              <p className="truncate text-xs text-muted-foreground">
                {pinnedWebsiteDisplayUrl(draft.url)}
              </p>
            </div>
            <label
              htmlFor={ids.name}
              title={t('websites.rename', 'Rename')}
              className="cursor-text self-start p-1 text-muted-foreground hover:text-foreground"
            >
              <Pencil aria-hidden className="size-3.5" />
              <span className="sr-only">{t('websites.rename', 'Rename')}</span>
            </label>
          </div>
          {note ? <p className="text-xs leading-4.5 text-muted-foreground">{note}</p> : null}
          <DialogDisclosure
            variant="plain"
            label={t('websites.options', 'Options')}
            open={optionsOpen}
            onOpenChange={setOptionsOpen}
          >
            <div className="flex flex-col gap-3.5 pt-2.5">
              <div className="flex flex-col gap-1">
                <p className="text-[13px] leading-none font-medium">{t('websites.icon', 'Icon')}</p>
                <IconChoices site={draft} onChoose={choose} />
              </div>
              {ownProfiles.length > 0 || draft.profileId ? (
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor={ids.profile} variant="dialog-field">
                    {t('websites.signedInAs', 'Use logins from')}
                  </Label>
                  <Select
                    value={draft.profileId ?? 'default'}
                    onValueChange={(value) =>
                      choose({ profileId: value === 'default' ? null : value })
                    }
                  >
                    <SelectTrigger id={ids.profile} size="sm" className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="default">
                        {t('websites.defaultLogins', 'Your browser tabs')}
                      </SelectItem>
                      {ownProfiles.map((profile) => (
                        <SelectItem key={profile.id} value={profile.id}>
                          {translateBrowserSessionProfileLabel(profile.label, profile.id, t)}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              ) : null}
              <div className="flex flex-col gap-1.5">
                <Label htmlFor={ids.links} variant="dialog-field">
                  {t('websites.openLinksIn', 'Open new-tab links in')}
                </Label>
                <Select
                  value={draft.links}
                  onValueChange={(value) =>
                    choose({ links: value === 'system' ? 'system' : 'orca' })
                  }
                >
                  <SelectTrigger id={ids.links} size="sm" className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="orca">
                      {t('websites.linksInOrca', 'An Orca browser tab')}
                    </SelectItem>
                    <SelectItem value="system">
                      {t('websites.linksInSystem', 'Your default browser')}
                    </SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
          </DialogDisclosure>
        </>
      ) : null}

      {failure ? <DialogError>{failure}</DialogError> : null}
      <DialogFooter>
        <DialogCancel />
        <Button type="submit" size="sm" disabled={!draft || saving}>
          {saved ? t('websites.save', 'Save') : t('websites.pin', 'Pin')}
        </Button>
      </DialogFooter>
    </form>
  )
}

/** Pins a website, or edits one: the same form either way. */
export default function WebsiteDialog(): React.JSX.Element {
  const open = useWebsiteDialogStore((state) => state.open)
  const request = useWebsiteDialogStore((state) => state.request)
  const session = useWebsiteDialogStore((state) => state.session)
  return (
    <Dialog open={open} onOpenChange={(next) => (next ? undefined : closeWebsiteDialog())}>
      <DialogContent
        size="form"
        scrollable
        {...(request.kind === 'edit' ? { 'aria-describedby': undefined } : {})}
      >
        <WebsiteForm key={session} request={request} />
      </DialogContent>
    </Dialog>
  )
}
