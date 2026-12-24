/** `orca plugin open` / `shot`: main asks this window to show a plugin view and answers it. */
export function registerPluginViewIpcBridge(unsubs: (() => void)[]): void {
  const plugins = window.api?.plugins
  if (!plugins?.onViewRequest || !plugins.answerViewRequest) {
    return
  }
  const answer = plugins.answerViewRequest
  const inFlight = new Map<string, AbortController>()
  if (plugins.onViewCancel) {
    unsubs.push(
      plugins.onViewCancel((requestId) => {
        inFlight.get(requestId)?.abort()
      })
    )
  }
  unsubs.push(() => {
    for (const controller of inFlight.values()) {
      controller.abort()
    }
    inFlight.clear()
  })
  unsubs.push(
    plugins.onViewRequest((request) => {
      const controller = new AbortController()
      inFlight.set(request.requestId, controller)
      // Lazy: the handler pulls in plugin stores most sessions never need.
      void import('@/components/plugins/view/plugin-view-request-handler')
        .then(({ handlePluginViewRequest }) => handlePluginViewRequest(request, controller.signal))
        .then(answer, (error: unknown) =>
          answer({
            requestId: request.requestId,
            ok: false,
            code: 'renderer_error',
            message: error instanceof Error ? error.message : String(error)
          })
        )
        .finally(() => {
          if (inFlight.get(request.requestId) === controller) {
            inFlight.delete(request.requestId)
          }
        })
    })
  )
}
