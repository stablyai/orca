import {
  CLIENT_READABLE_SETTINGS,
  type ClientReadableSetting,
  type ClientReadableSettingKey,
  type ClientReadableSettings,
  type SettingLeftOutOfUpdateReply
} from '#shared/rpc-contract/client-ui/client-readable-setting-declarations'

const DECLARATIONS: { readonly [K in ClientReadableSettingKey]: ClientReadableSetting<K> } =
  CLIENT_READABLE_SETTINGS

function isClientReadableSettingKey(key: string): key is ClientReadableSettingKey {
  return Object.hasOwn(CLIENT_READABLE_SETTINGS, key)
}

const KEYS = Object.keys(CLIENT_READABLE_SETTINGS).filter(isClientReadableSettingKey)

export const SETTINGS_WINDOW_MUST_SEND_AS_BOOLEAN = KEYS.filter(
  (key) => DECLARATIONS[key].windowMustSendBoolean
)

export function projectClientReadableSettings(
  settings: Partial<ClientReadableSettings>
): ClientReadableSettings {
  const read = <K extends ClientReadableSettingKey>(key: K) => DECLARATIONS[key].read(settings[key])
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: every declared key is read by its own typed reader.
  return Object.fromEntries(KEYS.map((key) => [key, read(key)])) as ClientReadableSettings
}

export function withoutSettingsLeftOutOfUpdateReply<T extends object>(
  reply: T
): Omit<T, SettingLeftOutOfUpdateReply> {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the flagged keys are dropped.
  return Object.fromEntries(
    Object.entries(reply).filter(
      ([key]) => !(isClientReadableSettingKey(key) && DECLARATIONS[key].leftOutOfUpdateReply)
    )
  ) as Omit<T, SettingLeftOutOfUpdateReply>
}
