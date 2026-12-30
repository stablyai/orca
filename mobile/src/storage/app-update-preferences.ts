import AsyncStorage from '@react-native-async-storage/async-storage'
import * as z from 'zod'
import { createStoredSetting } from './create-stored-setting'

const LAST_CHECKED_AT_KEY = 'orca:appUpdate:lastCheckedAt'
const LATEST_KEY = 'orca:appUpdate:latest'
const DISMISSED_VERSION_KEY = 'orca:appUpdate:dismissedVersion'

export type KnownAppUpdate = {
  readonly version: string
  readonly versionCode?: number
  readonly url: string
}

export type AppUpdatePreferences = {
  readonly lastCheckedAt: number | null
  readonly latest: KnownAppUpdate | null
  readonly dismissedVersion: string | null
}

export const EMPTY_APP_UPDATE_PREFERENCES: AppUpdatePreferences = {
  lastCheckedAt: null,
  latest: null,
  dismissedVersion: null
}

const knownAppUpdateSchema = z.object({
  version: z.string(),
  versionCode: z.number().int().positive().optional(),
  url: z.string()
})

// Discard only the corrupt field; preserve adjacent check and dismissal state.
function parseLatest(raw: string | null): KnownAppUpdate | null {
  try {
    const parsed = raw ? knownAppUpdateSchema.safeParse(JSON.parse(raw)) : null
    return parsed?.success ? parsed.data : null
  } catch {
    return null
  }
}

export async function loadAppUpdatePreferences(): Promise<AppUpdatePreferences> {
  try {
    const [[, checkedAt], [, latest], [, dismissed]] = await AsyncStorage.multiGet([
      LAST_CHECKED_AT_KEY,
      LATEST_KEY,
      DISMISSED_VERSION_KEY
    ])
    const lastCheckedAt = checkedAt === null ? null : Number(checkedAt)
    return {
      lastCheckedAt:
        lastCheckedAt !== null && Number.isFinite(lastCheckedAt) ? lastCheckedAt : null,
      latest: parseLatest(latest),
      dismissedVersion: dismissed
    }
  } catch {
    return EMPTY_APP_UPDATE_PREFERENCES
  }
}

export async function saveAppUpdateCheck(checkedAt: number | null, latest: KnownAppUpdate | null) {
  const latestValue = latest ? JSON.stringify(latest) : ''
  if (checkedAt === null) {
    await Promise.all([
      AsyncStorage.removeItem(LAST_CHECKED_AT_KEY),
      AsyncStorage.setItem(LATEST_KEY, latestValue)
    ])
    return
  }
  await AsyncStorage.multiSet([
    [LAST_CHECKED_AT_KEY, String(checkedAt)],
    [LATEST_KEY, latestValue]
  ])
}

export async function saveDismissedAppUpdateVersion(version: string): Promise<void> {
  await AsyncStorage.setItem(DISMISSED_VERSION_KEY, version)
}

/** When the person last chose to keep the retired GitHub app, or null. */
export const { load: loadKeptRetiredAppAt, save: saveKeptRetiredAppAt } = createStoredSetting<
  number | null
>({
  key: 'orca:appUpdate:keptRetiredAppAt',
  decode: (raw) => {
    const keptAt = raw === null ? null : Number(raw)
    return keptAt !== null && Number.isFinite(keptAt) ? keptAt : null
  },
  encode: String
})
