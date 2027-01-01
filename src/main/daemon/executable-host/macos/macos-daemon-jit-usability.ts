let isUsable = false
let listener: (() => void) | null = null

/** Serve mode and old macOS versions never run the JIT helper, so they must not download it. */
export function isMacDaemonJitUsable(): boolean {
  return isUsable
}

export function onMacDaemonJitUsable(next: (() => void) | null): void {
  listener = next
}

export function markMacDaemonJitUsable(): void {
  if (!isUsable) {
    isUsable = true
    listener?.()
  }
}
