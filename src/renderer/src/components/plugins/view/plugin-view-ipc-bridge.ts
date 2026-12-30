import { errorMessage } from '../../../../../shared/errors/error-message'

/** `orca plugin open` / `shot`: main asks this window to show a plugin view and answers it. */
export function registerPluginViewIpcBridge(unsubs: (() => void)[]): void {
  const plugins = window.api?.plugins
  if (!plugins?.onViewRequest || !plugins.answerViewRequest) {
    return
  }
  const answer = plugins.answerViewRequest
  const requests = new Map<string, AbortController>()
  unsubs.push(() => {
    for (const controller of requests.values()) {
      controller.abort()
    }
    requests.clear()
  })
  if (plugins.onViewRequestCancel) {
    unsubs.push(
      plugins.onViewRequestCancel(({ requestId }) => {
        requests.get(requestId)?.abort()
      })
    )
  }
  unsubs.push(
    plugins.onViewRequest((request) => {
      const controller = new AbortController()
      requests.set(request.requestId, controller)
      // Lazy: the handler pulls in plugin stores most sessions never need.
      void import('@/components/plugins/view/plugin-view-request-handler')
        .then(({ handlePluginViewRequest }) => handlePluginViewRequest(request, controller.signal))
        .then(answer, (error: unknown) =>
          answer({
            requestId: request.requestId,
            ok: false,
            code: 'renderer_error',
            message: errorMessage(error)
          })
        )
        .finally(() => requests.delete(request.requestId))
    })
  )
}
