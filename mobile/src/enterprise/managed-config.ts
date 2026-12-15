import { requireOptionalNativeModule, type NativeModule } from 'expo-modules-core'
import { Platform } from 'react-native'

declare class ManagedConfigModule extends NativeModule<{ onChange: () => void }> {
  getManagedConfig(): Promise<unknown>
}

const native = requireOptionalNativeModule<ManagedConfigModule>('OrcaManagedConfig')

export async function getManagedConfig(): Promise<unknown> {
  if (Platform.OS === 'web') {
    return {}
  }
  if (!native) {
    throw new Error('This build cannot read managed app configuration.')
  }
  return native.getManagedConfig()
}

export function subscribeManagedConfig(listener: () => void): () => void {
  const subscription = native?.addListener('onChange', listener)
  return () => subscription?.remove()
}
