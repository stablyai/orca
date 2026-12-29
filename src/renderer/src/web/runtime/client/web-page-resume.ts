/** Calls back when the page is shown again or the browser regains a network. */
export function onWebPageResume(callback: () => void): () => void {
  const onVisibilityChange = (): void => {
    if (document.visibilityState === 'visible') {
      callback()
    }
  }
  document.addEventListener('visibilitychange', onVisibilityChange)
  window.addEventListener('online', callback)
  return () => {
    document.removeEventListener('visibilitychange', onVisibilityChange)
    window.removeEventListener('online', callback)
  }
}
