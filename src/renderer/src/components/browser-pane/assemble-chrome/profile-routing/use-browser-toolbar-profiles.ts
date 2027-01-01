import { useState } from 'react'
import { toast } from 'sonner'
import { useMountedRef } from '@/hooks/useMountedRef'
import { useTranslate } from '@/i18n/use-translate'
import { runWithFinally } from '@/lib/run-with-finally'
import { appStoreActions } from '@/store/actions'
import { useRuntimeHostStatusSelector } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { useAppStoreEntry } from '@/store/use-app-store-keys'
import {
  BROWSER_CLIENT_PROFILE_SWITCH_RUNTIME_CAPABILITY,
  BROWSER_TAB_PROFILE_SWITCH_RUNTIME_CAPABILITY
} from '#shared/browser/runtime/browser-runtime-capabilities'
import type { BrowserSessionProfile } from '#shared/browser/workspaces/browser-workspace-types'
import { errorMessage } from '#shared/errors/error-message'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId
} from '#shared/execution-host/execution-host'
import type { BrowserToolbarProfileDialogsProps } from './browser-toolbar-profile-dialogs'
import type { BrowserToolbarProfileSubProps } from './browser-toolbar-profile-sub'
import { switchServerBrowserPageProfile } from './server-browser-page-profile-switch'

const NO_PROFILES: BrowserSessionProfile[] = []

/** The profiles a page can use on its own host, switching it to one, and creating one. */
export function useBrowserToolbarProfiles({
  currentProfileId,
  workspaceId,
  browserPageId,
  clientHostEnvironmentId,
  streamedPage
}: {
  currentProfileId: string | null
  workspaceId: string
  browserPageId: string
  clientHostEnvironmentId: string | null
  streamedPage: { environmentId: string; remotePageId: string | null } | null
}) {
  const t = useTranslate()
  // The page's own host, not the one Settings › Browser shows.
  const profileEnvironmentId = clientHostEnvironmentId ?? streamedPage?.environmentId ?? null
  const profileHostId = profileEnvironmentId
    ? toRuntimeExecutionHostId(profileEnvironmentId)
    : LOCAL_EXECUTION_HOST_ID
  const listedProfiles = useAppStoreEntry('browserSessionProfilesByHostId', profileHostId)
  const browserSessionProfiles = listedProfiles ?? NO_PROFILES
  const fetchBrowserSessionProfiles = appStoreActions.fetchBrowserSessionProfiles
  const switchBrowserTabProfile = appStoreActions.switchBrowserTabProfile
  const createBrowserSessionProfile = appStoreActions.createBrowserSessionProfile

  const [newProfileDialogOpen, setNewProfileDialogOpen] = useState(false)
  const [newProfileName, setNewProfileName] = useState('')
  const [isCreatingProfile, setIsCreatingProfile] = useState(false)
  const [switchingProfile, setSwitchingProfile] = useState(false)
  const serverSwitchesProfiles = useRuntimeHostStatusSelector(
    profileEnvironmentId,
    (entry) =>
      entry?.status?.capabilities?.includes(
        streamedPage
          ? BROWSER_TAB_PROFILE_SWITCH_RUNTIME_CAPABILITY
          : BROWSER_CLIENT_PROFILE_SWITCH_RUNTIME_CAPABILITY
      ) === true
  )
  const serverPageId = streamedPage ? streamedPage.remotePageId : browserPageId
  const showsProfileSub = !profileEnvironmentId || Boolean(serverSwitchesProfiles && serverPageId)
  const [pendingSwitchProfileId, setPendingSwitchProfileId] = useState<string | null | undefined>(
    undefined
  )
  const mountedRef = useMountedRef()

  const loadMissingProfiles = (): void => {
    // A failed listing lands as [], since a real one always has Default.
    if (showsProfileSub && !listedProfiles?.length) {
      void fetchBrowserSessionProfiles(profileHostId)
    }
  }

  const handleNewProfileDialogOpenChange = (open: boolean): void => {
    setNewProfileDialogOpen(open)
    if (!open) {
      setNewProfileName('')
    }
  }

  const effectiveProfileId = currentProfileId ?? 'default'
  const defaultProfile = browserSessionProfiles.find((p) => p.id === 'default')
  const allProfiles = defaultProfile
    ? [defaultProfile, ...browserSessionProfiles.filter((p) => p.id !== 'default')]
    : browserSessionProfiles

  const handleSwitchProfile = (profileId: string | null): void => {
    const targetId = profileId ?? 'default'
    if (targetId === effectiveProfileId) {
      return
    }
    setPendingSwitchProfileId(profileId)
  }

  // A server's page is switched by that server; a local page's tab switches here.
  const switchPageProfile = async (
    profileId: string | null,
    partition: string | null
  ): Promise<boolean> => {
    if (!profileEnvironmentId) {
      // Persist the partition with the profile so stale renderer mirrors cannot weaken tab isolation.
      switchBrowserTabProfile(workspaceId, profileId, partition)
      return true
    }
    if (!serverPageId) {
      return false
    }
    setSwitchingProfile(true)
    const switched = await switchServerBrowserPageProfile(
      profileEnvironmentId,
      serverPageId,
      profileId ?? 'default'
    ).then(
      () => true,
      (error: unknown) => {
        toast.error(errorMessage(error))
        return false
      }
    )
    if (mountedRef.current) {
      setSwitchingProfile(false)
    }
    return switched
  }

  const confirmSwitchProfile = async (): Promise<void> => {
    if (pendingSwitchProfileId === undefined) {
      return
    }
    const targetId = pendingSwitchProfileId ?? 'default'
    const profile = browserSessionProfiles.find((p) => p.id === targetId)
    setPendingSwitchProfileId(undefined)
    if (await switchPageProfile(pendingSwitchProfileId, profile?.partition ?? null)) {
      toast.success(
        t(
          'auto.components.browser.pane.BrowserToolbarMenu.3ccd29d771',
          'Switched to {{value0}} profile',
          { value0: profile?.label ?? 'Default' }
        )
      )
    }
  }

  const handleCreateProfile = async (): Promise<void> => {
    const trimmed = newProfileName.trim()
    if (!trimmed) {
      return
    }

    setIsCreatingProfile(true)
    await runWithFinally(
      async () => {
        const profile = await createBrowserSessionProfile('isolated', trimmed, profileHostId)
        if (!profile) {
          if (mountedRef.current) {
            toast.error(
              t(
                'auto.components.browser.pane.BrowserToolbarMenu.4d2f9f13a7',
                'Failed to create profile.'
              )
            )
          }
          return
        }

        if (!mountedRef.current) {
          return
        }

        setNewProfileDialogOpen(false)
        setNewProfileName('')

        if (await switchPageProfile(profile.id, profile.partition)) {
          toast.success(
            t(
              'auto.components.browser.pane.BrowserToolbarMenu.a7a86702b3',
              'Created and switched to {{value0}} profile',
              { value0: profile.label }
            )
          )
        }
      },
      () => {
        if (mountedRef.current) {
          setIsCreatingProfile(false)
        }
      }
    )
  }

  const profileSub: BrowserToolbarProfileSubProps | null = showsProfileSub
    ? {
        browserPageId,
        allProfiles,
        switching: switchingProfile,
        effectiveProfileId,
        onSwitchProfile: handleSwitchProfile,
        onNewProfile: () => setNewProfileDialogOpen(true)
      }
    : null
  const profileDialogs: BrowserToolbarProfileDialogsProps = {
    pendingSwitchProfileId,
    onPendingSwitchChange: () => setPendingSwitchProfileId(undefined),
    onConfirmSwitch: () => void confirmSwitchProfile(),
    newProfileDialogOpen,
    onNewProfileDialogOpenChange: handleNewProfileDialogOpenChange,
    newProfileName,
    onNewProfileNameChange: setNewProfileName,
    isCreatingProfile,
    onCreateProfile: () => void handleCreateProfile(),
    onCancelNewProfile: () => {
      setNewProfileDialogOpen(false)
      setNewProfileName('')
    }
  }
  return { effectiveProfileId, profileSub, profileDialogs, loadMissingProfiles }
}
