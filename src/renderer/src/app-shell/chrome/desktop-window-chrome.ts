export type DesktopWindowChromeInput = {
  platform: NodeJS.Platform
  isWebClient: boolean
}

export function isPairedWebClientWindow(): boolean {
  return (globalThis as { __ORCA_WEB_CLIENT__?: boolean }).__ORCA_WEB_CLIENT__ === true
}

export function isLocalWindowsDesktopClient(): boolean {
  return (
    !isPairedWebClientWindow() &&
    typeof navigator !== 'undefined' &&
    navigator.userAgent.includes('Windows')
  )
}

export function shouldRenderDesktopWindowChrome({
  platform,
  isWebClient
}: DesktopWindowChromeInput): boolean {
  return !isWebClient && (platform === 'win32' || platform === 'linux')
}

/** Windows uses Electron's native Window Controls Overlay; frameless Linux still needs renderer-drawn controls. */
export function shouldRenderCustomWindowControls({
  platform,
  isWebClient
}: DesktopWindowChromeInput): boolean {
  return !isWebClient && platform === 'linux'
}

export function resolveWindowControlsWidth(chrome: DesktopWindowChromeInput): string {
  if (!shouldRenderDesktopWindowChrome(chrome)) {
    return '0px'
  }
  // webFrame zoom scales CSS pixels while Windows native caption buttons stay fixed-width.
  return chrome.platform === 'win32' ? 'calc(138px / var(--ui-zoom-factor, 1))' : '138px'
}

export function canUseLinuxTilingWindowMode(chrome: DesktopWindowChromeInput): boolean {
  return chrome.platform === 'linux' && shouldRenderDesktopWindowChrome(chrome)
}
