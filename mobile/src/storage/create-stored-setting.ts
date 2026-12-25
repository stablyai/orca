import AsyncStorage from '@react-native-async-storage/async-storage'

type StoredSettingOptions<T> = {
  key: string
  /** Null (nothing saved, or storage failed) must give the default; a throw on a bad value does too. */
  decode: (raw: string | null) => T
  encode: (value: T) => string
  /** Pass `persistMirrored` for a key that web pages also read. */
  write?: (key: string, value: string) => Promise<void>
}

/** A device setting its screen loads and saves itself; `createStoredPreference` shares one live value instead. */
export function createStoredSetting<T>({
  key,
  decode,
  encode,
  write = (writeKey, value) => AsyncStorage.setItem(writeKey, value)
}: StoredSettingOptions<T>) {
  async function load(): Promise<T> {
    try {
      return decode(await AsyncStorage.getItem(key))
    } catch {
      return decode(null)
    }
  }

  async function save(value: T): Promise<void> {
    await write(key, encode(value))
  }

  return { load, save }
}
