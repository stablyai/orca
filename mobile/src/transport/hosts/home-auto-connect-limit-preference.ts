import { createStoredPreference } from '../../storage/create-stored-preference'
import { HOME_AUTO_CONNECT_LIMIT, type HomeAutoConnectLimit } from './home-host-auto-connect'

export type HomeAutoConnectLimitChoice = '3' | '6' | '10' | 'all'

export const HOME_AUTO_CONNECT_LIMIT_CHOICES: readonly HomeAutoConnectLimitChoice[] = [
  '3',
  '6',
  '10',
  'all'
]

export const DEFAULT_HOME_AUTO_CONNECT_LIMIT_CHOICE: HomeAutoConnectLimitChoice = '6'
export const HOME_AUTO_CONNECT_LIMIT_KEY = 'orca:homeAutoConnectLimit'

export function normalizeHomeAutoConnectLimitChoice(
  raw: string | null | undefined
): HomeAutoConnectLimitChoice {
  return raw === '3' || raw === '6' || raw === '10' || raw === 'all'
    ? raw
    : DEFAULT_HOME_AUTO_CONNECT_LIMIT_CHOICE
}

export function resolveHomeAutoConnectLimit(
  choice: HomeAutoConnectLimitChoice
): HomeAutoConnectLimit {
  switch (choice) {
    case '3':
      return 3
    case '6':
      return HOME_AUTO_CONNECT_LIMIT
    case '10':
      return 10
    case 'all':
      return null
  }
}

/** Maximum number of recently used desktops Home auto-connects on startup. */
export const { useValue: useHomeAutoConnectLimitChoice, setValue: setHomeAutoConnectLimitChoice } =
  createStoredPreference<HomeAutoConnectLimitChoice>({
    key: HOME_AUTO_CONNECT_LIMIT_KEY,
    initial: DEFAULT_HOME_AUTO_CONNECT_LIMIT_CHOICE,
    decode: normalizeHomeAutoConnectLimitChoice,
    encode: String,
    saveFailedMessage: 'Auto-connect host limit could not be saved'
  })
