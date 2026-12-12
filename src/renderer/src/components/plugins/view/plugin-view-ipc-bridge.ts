/** `orca plugin open` / `shot`: main asks this window to show a plugin view and answers it. */
export function registerPluginViewIpcBridge(unsubs: (() => void)[]): void {
  const plugins = window.api?.plugins
  if (!plugins?.onViewRequest || !plugins.answerViewRequest) {
    return
  }
  const answer = plugins.answerViewRequest
  const chatOpens = new Map<string, AbortController>()
  unsubs.push(() => {
    for (const controller of chatOpens.values()) {
      controller.abort()
    }
    chatOpens.clear()
  })
  unsubs.push(
    plugins.onViewRequest((request) => {
      if (request.kind === 'cancel-chat-open') {
        chatOpens.get(request.requestId)?.abort()
        return
      }
      const chatOpen = request.kind === 'open-chat-session' ? new AbortController() : undefined
      if (chatOpen) {
        chatOpens.set(request.requestId, chatOpen)
      }
      // Lazy: the handler pulls in plugin stores most sessions never need.
      void import('@/components/plugins/view/plugin-view-request-handler')
        .then(({ handlePluginViewRequest }) => handlePluginViewRequest(request, chatOpen?.signal))
        .then(answer, (error: unknown) =>
          answer({
            requestId: request.requestId,
            ok: false,
            code: 'renderer_error',
            message: error instanceof Error ? error.message : String(error)
          })
        )
        .finally(() => chatOpens.delete(request.requestId))
    })
  )
}
