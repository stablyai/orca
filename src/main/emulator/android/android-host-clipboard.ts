/** Where device copies go on a host that has a clipboard. */
export type AndroidHostClipboard = {
  /** The person's setting, read when a stream starts and again for each copy. */
  enabled: () => boolean
  write: (text: string) => void
}

let hostClipboard: AndroidHostClipboard | null = null

// A headless host sets none, so its scrcpy servers never report the device clipboard.
export function setAndroidHostClipboard(next: AndroidHostClipboard | null): void {
  hostClipboard = next
}

export function androidHostClipboard(): AndroidHostClipboard | null {
  return hostClipboard
}
