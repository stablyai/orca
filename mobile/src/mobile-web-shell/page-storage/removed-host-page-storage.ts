import AsyncStorage from '@react-native-async-storage/async-storage'
import { persistMirrored } from '../../storage/mirrored-storage-keys'
import { isHostWorkspaceStorageKey } from './page-storage-keys'

export async function forgetHostPageStorage(hostId: string): Promise<void> {
  const keys = await AsyncStorage.getAllKeys()
  await Promise.all(
    keys
      .filter((key) => key === `orca:pins:${hostId}` || isHostWorkspaceStorageKey(key, hostId))
      .map((key) => persistMirrored(key, null))
  )
}
