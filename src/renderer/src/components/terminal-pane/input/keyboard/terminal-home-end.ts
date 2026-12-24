type HomeEndKeyEvent = Pick<
  KeyboardEvent,
  'type' | 'key' | 'keyCode' | 'isComposing' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey'
>

/** SS3 bytes for bare Home/End on a macOS PTY host, or null to keep xterm's own encoding. */
export function resolveMacHostHomeEndInput(
  event: HomeEndKeyEvent,
  context: {
    kittyKeyboardFlags: number
    /** xterm must flush an ended composition's text before this key, so it keeps the key. */
    compositionPending: boolean
    getKnownHostPlatform: () => NodeJS.Platform | null
  }
): string | null {
  if (
    event.type !== 'keydown' ||
    (event.key !== 'Home' && event.key !== 'End') ||
    event.metaKey ||
    event.ctrlKey ||
    event.altKey ||
    event.shiftKey ||
    event.isComposing ||
    event.keyCode === 229 ||
    context.compositionPending ||
    context.kittyKeyboardFlags !== 0 ||
    context.getKnownHostPlatform() !== 'darwin'
  ) {
    return null
  }
  // Why: macOS /etc/zshrc and libedit bind terminfo's khome/kend (SS3) without enabling DECCKM, so xterm's CSI H/F is unbound.
  return event.key === 'Home' ? '\x1bOH' : '\x1bOF'
}
