/** Runs serialized in the page's main world, where Electron's own `prompt()` throws. */
export function installBrowserWindowPrompt(
  ask: (message: string, defaultText: string) => string | null
): void {
  const install = (): void => {
    try {
      window.prompt = (message = '', defaultText = '') => ask(`${message}`, `${defaultText}`)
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
