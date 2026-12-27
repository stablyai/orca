let latestClipboardAction = 0

/** Marks a clipboard action as the newest; the returned check turns false once another one starts. */
export function startClipboardAction(): () => boolean {
  const mine = ++latestClipboardAction
  return () => mine === latestClipboardAction
}
