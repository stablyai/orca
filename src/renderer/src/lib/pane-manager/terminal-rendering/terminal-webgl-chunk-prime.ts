/** Wrap a terminal-hosting chunk's import so the WebGL addon loads alongside it; windows that never show a terminal never fetch it. */
export function withTerminalWebglPrime<T>(load: () => Promise<T>): () => Promise<T> {
  return () => {
    void import('./pane-webgl-renderer')
      .then(({ primeTerminalWebglAddon }) => primeTerminalWebglAddon())
      .catch(() => {})
    return load()
  }
}
