import { createStoredSetting } from '../../storage/create-stored-setting'
import { lastVisitedHostId } from '../../worktree/navigation/last-visited-worktree-by-host'

const stored = createStoredSetting<string | null>({
  key: 'orca:lastLauncherHostId',
  decode: (raw) => raw || null,
  encode: (hostId) => hostId ?? ''
})

/** The computer the launcher last opened on, else the one whose workspace was. */
export const loadLastLauncherHost = async () => (await stored.load()) ?? (await lastVisitedHostId())

export const saveLastLauncherHost = (hostId: string) => void stored.save(hostId).catch(() => {})
