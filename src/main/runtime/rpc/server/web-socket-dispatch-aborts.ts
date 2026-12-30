import type { WebSocket } from 'ws'

/** Aborts the dispatches still running for a socket when it closes or on `rpc.cancel`. */
export class WebSocketDispatchAborts {
  private readonly states = new Map<
    WebSocket,
    { controllers: Map<string, AbortController>; abortOnClose: () => void }
  >()

  register(
    ws: WebSocket,
    requestId: string
  ): {
    signal: AbortSignal
    dispose: () => void
  } {
    const abortController = new AbortController()
    if (ws.readyState !== ws.OPEN) {
      abortController.abort()
      return { signal: abortController.signal, dispose: () => {} }
    }

    let state = this.states.get(ws)
    if (!state) {
      state = {
        controllers: new Map(),
        abortOnClose: () => this.abortAll(ws)
      }
      this.states.set(ws, state)
      // Why: many streaming RPCs share one WebSocket; one socket-level abort fan-out avoids MaxListenersExceededWarning.
      ws.on('close', state.abortOnClose)
      ws.on('error', state.abortOnClose)
    }
    state.controllers.set(requestId, abortController)

    return {
      signal: abortController.signal,
      dispose: () => {
        const current = this.states.get(ws)
        if (!current || current.controllers.get(requestId) !== abortController) {
          return
        }
        current.controllers.delete(requestId)
        this.cleanupIfEmpty(ws, current)
      }
    }
  }

  abortRequest(ws: WebSocket, requestId: string): boolean {
    const state = this.states.get(ws)
    const controller = state?.controllers.get(requestId)
    if (!state || !controller) {
      return false
    }
    state.controllers.delete(requestId)
    this.cleanupIfEmpty(ws, state)
    controller.abort()
    return true
  }

  abortAll(ws: WebSocket): void {
    const state = this.states.get(ws)
    if (!state) {
      return
    }
    this.states.delete(ws)
    ws.off('close', state.abortOnClose)
    ws.off('error', state.abortOnClose)
    for (const controller of state.controllers.values()) {
      controller.abort()
    }
    state.controllers.clear()
  }

  private cleanupIfEmpty(
    ws: WebSocket,
    state: { controllers: Map<string, AbortController>; abortOnClose: () => void }
  ): void {
    if (state.controllers.size > 0) {
      return
    }
    this.states.delete(ws)
    ws.off('close', state.abortOnClose)
    ws.off('error', state.abortOnClose)
  }
}
