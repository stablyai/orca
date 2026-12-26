export function watchBrowserHostPixelRatio(): () => void {
  const report = window.api.browser.reportHostDevicePixelRatio
  if (!report) {
    return () => {}
  }
  let query: MediaQueryList
  const changed = (): void => {
    query?.removeEventListener('change', changed)
    report(window.devicePixelRatio)
    query = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`)
    query.addEventListener('change', changed)
  }
  changed()
  return () => query.removeEventListener('change', changed)
}
