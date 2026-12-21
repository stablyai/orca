export function shouldUseQuiboShell(capturingPluginShot: boolean): boolean {
  if (capturingPluginShot) {
    return false
  }
  if (typeof window !== 'undefined' && window.localStorage?.getItem('quibo.legacyShell') === '1') {
    return false
  }
  return true
}
