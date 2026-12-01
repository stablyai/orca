import React, { useState } from 'react'
import { Loader2, Plus, UserRoundCog } from 'lucide-react'
import { useAppStore } from '@/store/index'
import { useTranslate } from '@/i18n/use-translate'
import {
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem
} from '@/components/ui/dropdown-menu'
import { nextNewProfileName } from './new-profile-name'

/**
 * The profile list (radio, active one marked) plus "New profile", as dropdown rows. Shared by the app
 * rail's account menu and the classic sidebar footer, so switching is reachable whether or not the
 * experimental rail is on (existing profiles default it off).
 */
export function ProfileSwitcherMenuItems(): React.JSX.Element {
  const t = useTranslate()
  const profiles = useAppStore((s) => s.orcaProfiles)
  const activeProfileId = useAppStore((s) => s.activeOrcaProfileId)
  const switching = useAppStore((s) => s.orcaProfileSwitching)
  const [creating, setCreating] = useState(false)
  const [switchingToId, setSwitchingToId] = useState<string | null>(null)

  const handleSwitch = (profileId: string): void => {
    if (profileId === activeProfileId || switching) {
      return
    }
    setSwitchingToId(profileId)
    void useAppStore
      .getState()
      .switchOrcaProfile(profileId)
      .finally(() => setSwitchingToId(null))
  }

  const handleCreate = (): void => {
    if (creating || switching) {
      return
    }
    setCreating(true)
    void (async () => {
      const created = await useAppStore
        .getState()
        .createLocalOrcaProfile(nextNewProfileName(profiles.map((profile) => profile.name)))
      setCreating(false)
      if (created && created.id !== activeProfileId) {
        handleSwitch(created.id)
      }
    })()
  }

  return (
    <>
      <DropdownMenuRadioGroup value={activeProfileId ?? undefined} onValueChange={handleSwitch}>
        {profiles.map((profile) => (
          <DropdownMenuRadioItem key={profile.id} value={profile.id} disabled={switching}>
            <span
              aria-hidden
              className="flex size-3.5 shrink-0 items-center justify-center rounded-full bg-foreground/15 text-[9px] font-semibold text-foreground"
            >
              {profile.avatar.initials}
            </span>
            <span className="truncate">{profile.name}</span>
            {switchingToId === profile.id ? (
              <Loader2
                className="ml-auto size-3.5 shrink-0 animate-spin"
                aria-label={t('orcaProfiles.switcher.switching', 'Switching…')}
              />
            ) : null}
          </DropdownMenuRadioItem>
        ))}
      </DropdownMenuRadioGroup>
      <DropdownMenuItem disabled={creating || switching} onSelect={handleCreate}>
        {creating ? <Loader2 className="size-3.5 animate-spin" /> : <Plus className="size-3.5" />}
        {t('orcaProfiles.switcher.new', 'New profile')}
      </DropdownMenuItem>
      <DropdownMenuItem
        onSelect={() => {
          const state = useAppStore.getState()
          state.openSettingsTarget({ pane: 'profiles', repoId: null })
          state.openSettingsPage()
        }}
      >
        <UserRoundCog className="size-3.5" />
        {t('orcaProfiles.switcher.manage', 'Manage profiles…')}
      </DropdownMenuItem>
    </>
  )
}
