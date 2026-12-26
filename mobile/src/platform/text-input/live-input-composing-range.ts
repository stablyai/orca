export function isAndroidUserAgent(): boolean {
  return globalThis.navigator?.userAgent?.includes('Android') === true
}

export function reportedLiveInputComposing(isComposing: boolean | undefined): boolean | undefined {
  // Android keyboards compose every Latin word; ignore active composition so ASCII echoes per key,
  // while preserving explicit non-composing commits (insertText / compositionend) for immediate delivery.
  if (isComposing === true && isAndroidUserAgent()) {
    return undefined
  }
  return isComposing
}
