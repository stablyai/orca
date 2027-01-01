import { DeviceEventEmitter } from 'react-native'

/**
 * A tap in a page is about to open one of the app's own screens. The app never saw that tap, and the second
 * half of a double tap lands on the new screen. Pressability listens for this (patches/react-native).
 */
export function notePageTap(): void {
  DeviceEventEmitter.emit('orcaPageTap')
}
