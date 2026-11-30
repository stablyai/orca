import React, { useState } from 'react'
import { Pencil, Plus, Trash2 } from 'lucide-react'
import { useAppStore } from '@/store'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { Button } from '@/components/ui/button'
import { DropdownMenuItem, DropdownMenuSeparator } from '@/components/ui/dropdown-menu'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { nextNewProfileName } from '@/components/orca-profiles/new-profile-name'
import {
  orcaProfileDeleteBlockedReason,
  type OrcaProfileDeleteBlockedReason
} from '../../../../../shared/orca-profiles/orca-profile-edits'
import type { OrcaProfileSummary } from '../../../../../shared/orca-profiles/orca-profiles'
import { ServerListRow, ServerRowChip } from '../host-rows/ServerListRow'
import { ProfileDeleteDialog } from './ProfileDeleteDialog'
import { ProfileNameDialog, type ProfileNameDialogTarget } from './ProfileNameDialog'

function deleteBlockedText(reason: OrcaProfileDeleteBlockedReason, t: Translate): string {
  switch (reason) {
    case 'active':
      return t(
        'orcaProfiles.manage.deleteBlockedActive',
        'Switch to another profile to delete this one.'
      )
    case 'default':
      return t('orcaProfiles.manage.deleteBlockedDefault', 'The default profile can’t be deleted.')
    case 'signed-in':
      return t(
        'orcaProfiles.manage.deleteBlockedSignedIn',
        'Sign out of this profile to delete it.'
      )
    case 'restart-required':
      return t(
        'orcaProfiles.manage.deleteBlockedRestart',
        'Restart Orca to delete this profile. It has been open since Orca started.'
      )
  }
}

/** Settings → Profiles: every profile of this data folder, with the actions the switcher menu has no room for. */
export function ProfilesSettingsPane(): React.JSX.Element {
  const t = useTranslate()
  const profiles = useAppStore((s) => s.orcaProfiles)
  const activeProfileId = useAppStore((s) => s.activeOrcaProfileId)
  const openedThisRun = useAppStore((s) => s.orcaProfilesOpenedThisRun)
  const switching = useAppStore((s) => s.orcaProfileSwitching)
  const [nameTarget, setNameTarget] = useState<ProfileNameDialogTarget | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<OrcaProfileSummary | null>(null)
  const [switchingToId, setSwitchingToId] = useState<string | null>(null)
  const renamedId = nameTarget?.kind === 'rename' ? nameTarget.profile.id : null

  const switchTo = (profileId: string): void => {
    setSwitchingToId(profileId)
    // On success every window reloads into the profile, this pane included.
    void useAppStore
      .getState()
      .switchOrcaProfile(profileId)
      .finally(() => setSwitchingToId(null))
  }

  return (
    <div className="space-y-2">
      <div className="flex min-h-6 items-center justify-between gap-2">
        <span className="text-xs font-medium text-muted-foreground">
          {t('orcaProfiles.manage.listCaption', 'Profiles in this Orca')}
        </span>
        <Button
          type="button"
          variant="outline"
          size="xs"
          disabled={switching}
          onClick={() =>
            setNameTarget({
              kind: 'create',
              suggestedName: nextNewProfileName(profiles.map((profile) => profile.name))
            })
          }
        >
          <Plus />
          {t('orcaProfiles.switcher.new', 'New profile')}
        </Button>
      </div>
      <div className="divide-y divide-border rounded-lg border border-border bg-card">
        {profiles.map((profile) => {
          const active = profile.id === activeProfileId
          const blocked = orcaProfileDeleteBlockedReason(profile, activeProfileId, openedThisRun)
          return (
            <ServerListRow
              key={profile.id}
              name={profile.name}
              icon={
                <span
                  aria-hidden
                  className="flex size-5 items-center justify-center rounded-full bg-foreground/15 text-3xs font-semibold text-foreground"
                >
                  {profile.avatar.initials}
                </span>
              }
              chips={
                active ? (
                  <ServerRowChip>{t('orcaProfiles.manage.activeChip', 'Active')}</ServerRowChip>
                ) : null
              }
              meta={
                profile.cloud ? (
                  <span className="truncate">
                    {t('orcaProfiles.manage.signedInAs', 'Signed in as {{email}}', {
                      email: profile.cloud.email
                    })}
                  </span>
                ) : null
              }
              status={null}
              primaryAction={
                active ? null : (
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    disabled={switching}
                    onClick={() => switchTo(profile.id)}
                  >
                    {switchingToId === profile.id ? <LoadingSpinner className="size-3" /> : null}
                    {t('orcaProfiles.manage.switch', 'Switch')}
                  </Button>
                )
              }
              menuDisabled={switching}
              menuItems={
                <>
                  <DropdownMenuItem onSelect={() => setNameTarget({ kind: 'rename', profile })}>
                    <Pencil />
                    {t('orcaProfiles.manage.rename', 'Rename…')}
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    variant="destructive"
                    disabled={blocked !== null}
                    onSelect={() => setDeleteTarget(profile)}
                  >
                    <Trash2 />
                    {t('orcaProfiles.manage.delete', 'Delete…')}
                  </DropdownMenuItem>
                  {blocked ? (
                    <p className="max-w-60 px-2 pb-1.5 text-2xs leading-4 text-muted-foreground">
                      {deleteBlockedText(blocked, t)}
                    </p>
                  ) : null}
                </>
              }
            />
          )
        })}
      </div>
      <ProfileNameDialog
        target={nameTarget}
        takenNames={profiles
          .filter((profile) => profile.id !== renamedId)
          .map((profile) => profile.name)}
        onClose={() => setNameTarget(null)}
      />
      <ProfileDeleteDialog profile={deleteTarget} onClose={() => setDeleteTarget(null)} />
    </div>
  )
}
