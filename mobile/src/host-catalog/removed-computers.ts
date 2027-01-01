import AsyncStorage from '@react-native-async-storage/async-storage'
import * as z from 'zod'

const STORAGE_KEY = 'orca:removed-computers'
const Keys = z.array(z.string())
const MAX_KEPT = 200

/** Public keys of the computers a person took off this phone; signing in does not bring one back by itself. */
export async function loadRemovedComputers(): Promise<readonly string[]> {
  const raw = await AsyncStorage.getItem(STORAGE_KEY)
  try {
    return Keys.parse(JSON.parse(raw ?? '[]'))
  } catch {
    return []
  }
}

/** Only from a mutation of the host list, which runs one at a time. */
export async function setComputerRemoved(publicKey: string, removed: boolean): Promise<void> {
  const before = await loadRemovedComputers()
  if (before.includes(publicKey) !== removed) {
    const others = before.filter((key) => key !== publicKey)
    const next = removed ? [...others, publicKey].slice(-MAX_KEPT) : others
    await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(next))
  }
}
