import { useEffect, useId } from 'react'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { useTranslate } from '@/i18n/use-translate'
import { translateBrowserSessionProfileLabel } from '@/lib/browser/profiles/browser-session-profile-label'
import { appStoreActions } from '@/store/actions'
import { useAppStoreEntry } from '@/store/use-app-store-keys'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import type { WebsiteChoices, WebsiteDraft } from './use-website-form'
import { IconChoices } from './WebsiteDialogParts'

/** Icon, logins and links: everything that has a good default. */
export function WebsiteOptions({
  draft,
  choose
}: {
  draft: WebsiteDraft
  choose: (choice: WebsiteChoices) => void
}): React.JSX.Element {
  const t = useTranslate()
  const ids = { profile: useId(), links: useId() }
  const profiles = useAppStoreEntry('browserSessionProfilesByHostId', LOCAL_EXECUTION_HOST_ID)
  useEffect(() => {
    if (!profiles?.length) {
      void appStoreActions.fetchBrowserSessionProfiles(LOCAL_EXECUTION_HOST_ID)
    }
  }, [profiles?.length])
  const ownProfiles =
    profiles?.filter((profile) => !profile.owner && profile.id !== 'default') ?? []
  return (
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
            onValueChange={(value) => choose({ profileId: value === 'default' ? null : value })}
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
          onValueChange={(value) => choose({ links: value === 'system' ? 'system' : 'orca' })}
        >
          <SelectTrigger id={ids.links} size="sm" className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="orca">{t('websites.linksInOrca', 'An Orca browser tab')}</SelectItem>
            <SelectItem value="system">
              {t('websites.linksInSystem', 'Your default browser')}
            </SelectItem>
          </SelectContent>
        </Select>
      </div>
    </div>
  )
}
