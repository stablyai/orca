import {
  NATIVE_SENTINEL,
  hasNativeLoaders as detectNativeLoaders,
  type LoaderSpeed
} from '@stablyai/electron-native-loaders/protocol'

export { NATIVE_SENTINEL, type LoaderSpeed as NativeLoaderSpeed }

export function hasNativeLoaders(): boolean {
  if (typeof window === 'undefined') {
    return false
  }
  const detected = window.api?.platform?.get?.()?.nativeLoaders
  return detectNativeLoaders(detected)
}

/** Mark the root element once at startup so main.css offloads all .animate-spin loaders to the OS compositor. */
export function applyNativeLoadersToDocument(): void {
  if (typeof document === 'undefined' || !hasNativeLoaders()) {
    return
  }
  document.documentElement.dataset.nativeLoaders = '1'
}
