// A fixture answers this app's runtime from its `runtime.call` stub. An abortable request rides
// `runtime.subscribe` instead, so it gets the stub's answer, once.
export async function subscribeThroughCall(
  request: { method: string; params?: unknown },
  onResponse: (response: unknown) => void
): Promise<{ unsubscribe: () => void }> {
  onResponse(await window.api.runtime.call(request))
  return { unsubscribe: () => {} }
}
