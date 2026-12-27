import { hostOs } from '../platform/host-os'

export type ChatReadingSize = { body: number; leading: number; row: number; rowLeading: number }

let size: ChatReadingSize | null = null

/** Each platform's own reading size, as ChatGPT and Claude use it: Apple's body (17/25) on iPhone,
 *  Material's Body Large (16/24) on Android. Step lines sit one size under the prose. */
export function chatReadingSize(): ChatReadingSize {
  if (size === null) {
    const os = hostOs()
    size =
      os === 'ios' || os === 'macos'
        ? { body: 17, leading: 25, row: 15, rowLeading: 21 }
        : { body: 16, leading: 24, row: 14, rowLeading: 20 }
  }
  return size
}
