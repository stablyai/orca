import type { IPtyProvider } from '../../../providers/pty/provider-contract'
import { isPtyAlreadyGoneError } from './liveness'
import { ptyIncarnationById } from './ownership-state'

export async function shutdownProviderAndDetectExit(
  provider: IPtyProvider,
  id: string,
  opts: Parameters<IPtyProvider['shutdown']>[1]
): Promise<boolean> {
  let providerExitObserved = false
  const expectedIncarnationId = opts.expectedIncarnationId ?? ptyIncarnationById.get(id)
  const unsubscribe = provider.onExit((payload) => {
    if (
      payload.id === id &&
      (!expectedIncarnationId || payload.incarnationId === expectedIncarnationId)
    ) {
      providerExitObserved = true
    }
  })
  try {
    await provider.shutdown(id, expectedIncarnationId ? { ...opts, expectedIncarnationId } : opts)
  } catch (err) {
    if (!isPtyAlreadyGoneError(err) || !providerExitObserved) {
      throw err
    }
  } finally {
    unsubscribe()
  }
  return providerExitObserved
}
