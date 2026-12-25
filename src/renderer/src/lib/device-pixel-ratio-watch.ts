/** Calls onChange on each display-scale change; only this media query is guaranteed to fire for one, not resize. */
export function watchDevicePixelRatio(onChange: () => void): () => void {
  if (typeof matchMedia !== 'function') {
    return () => {}
  }
  let query: MediaQueryList | null = null
  const rearm = (): void => {
    query?.removeEventListener('change', handleChange)
    query = matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`)
    query.addEventListener('change', handleChange)
  }
  const handleChange = (): void => {
    rearm()
    onChange()
  }
  rearm()
  return () => query?.removeEventListener('change', handleChange)
}
