import AsyncStorage from '@react-native-async-storage/async-storage'

// Single native bridge / SQLite IN(...) query on device; falls back when unit-test mocks omit multiGet.
export async function multiGetAsyncStorage(
  keys: readonly string[]
): Promise<readonly (string | null)[]> {
  if (typeof AsyncStorage.multiGet === 'function') {
    const pairs = await AsyncStorage.multiGet(keys)
    return pairs.map(([, value]) => value)
  }
  return Promise.all(keys.map((key) => AsyncStorage.getItem(key)))
}
