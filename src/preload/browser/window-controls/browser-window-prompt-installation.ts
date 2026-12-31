/** Runs serialized in the page's main world, where Electron's own `prompt()` throws. */
export function installBrowserWindowPrompt(
  ask: (message: string, defaultText: string) => string | null | false
): void {
  // Chromium ignores dialogs of a page that is leaving; a question here would hold up the navigation.
  const isLeaving = (): boolean =>
    window.event?.isTrusted === true &&
    (['beforeunload', 'pagehide', 'unload'].includes(window.event.type) ||
      (window.event.type === 'visibilitychange' && document.visibilityState === 'hidden'))
  const install = (): void => {
    try {
      window.prompt = (message = '', defaultText = '') => {
        const answer = isLeaving() ? null : ask(`${message}`, `${defaultText}`)
        if (answer === false) {
          throw new Error('prompt() is not supported.')
        }
        return answer
      }
    } catch {}
  }
  install()
  if (window !== window.top) {
    // Electron sets its own in a subframe after the preload, but before the document has any node.
    const firstNode = new MutationObserver(() => {
      firstNode.disconnect()
      install()
    })
    firstNode.observe(document, { childList: true })
  }
}
