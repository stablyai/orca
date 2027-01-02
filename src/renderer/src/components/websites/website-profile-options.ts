import type { BrowserSessionProfile } from '#shared/browser/workspaces/browser-workspace-types'

type WebsiteProfileOptions = {
  /** True once the full local profile listing (which always includes Default) has arrived. */
  loaded: boolean
  /** Selectable non-default profiles: personal profiles plus any managed profile currently referenced by this website. */
  selectableProfiles: BrowserSessionProfile[]
  /** Set when the draft references a non-default profile ID not yet present in an unloaded local profile list. */
  loadingProfileId: string | null
  /** Set when the draft references a non-default profile ID absent from the loaded local profile list. */
  removedProfileId: string | null
  /** Whether the "Use logins from" picker should be rendered. */
  visible: boolean
}

export function resolveWebsiteProfileOptions({
  profiles,
  profilesComplete,
  draftProfileId,
  savedProfileId
}: {
  profiles: readonly BrowserSessionProfile[] | undefined
  /** True only when `profiles` came from a complete, successfully read listing. */
  profilesComplete: boolean
  draftProfileId: string | null
  savedProfileId?: string | null
}): WebsiteProfileOptions {
  const loaded = profilesComplete && Boolean(profiles?.some((profile) => profile.id === 'default'))
  const ownProfiles =
    profiles?.filter((profile) => !profile.owner && profile.id !== 'default') ?? []
  const keptManagedIds = new Set<string>()
  for (const id of [draftProfileId, savedProfileId]) {
    if (id && id !== 'default') {
      keptManagedIds.add(id)
    }
  }
  const extraManagedProfiles =
    profiles?.filter(
      (profile) =>
        Boolean(profile.owner) && profile.id !== 'default' && keptManagedIds.has(profile.id)
    ) ?? []
  const selectableProfiles = [...ownProfiles, ...extraManagedProfiles]
  const activeNonDefaultId = draftProfileId && draftProfileId !== 'default' ? draftProfileId : null
  const activeKnown =
    activeNonDefaultId !== null &&
    selectableProfiles.some((profile) => profile.id === activeNonDefaultId)
  const loadingProfileId =
    !loaded && activeNonDefaultId !== null && !activeKnown ? activeNonDefaultId : null
  const removedProfileId =
    loaded &&
    activeNonDefaultId !== null &&
    !profiles?.some((profile) => profile.id === activeNonDefaultId)
      ? activeNonDefaultId
      : null
  return {
    loaded,
    selectableProfiles,
    loadingProfileId,
    removedProfileId,
    visible: selectableProfiles.length > 0 || activeNonDefaultId !== null
  }
}
