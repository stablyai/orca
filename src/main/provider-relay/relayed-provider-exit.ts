import type { RelayedProviderOutput } from './relayed-provider-output'

const EXIT_AFTER_OUTPUT_WAIT_MS = 10_000

/** Give the reader time to take the tail before the chat hears the exit. */
export function finishRelayedProviderExit(
  output: RelayedProviderOutput,
  unbind: () => void,
  notify: (event: 'exit' | 'close') => void
): void {
  const taken = output.allTaken(EXIT_AFTER_OUTPUT_WAIT_MS)
  void taken.then(() => output.settle().finally(unbind))
  void taken.then(() =>
    setImmediate(() => {
      notify('exit')
      setImmediate(() => notify('close'))
    })
  )
}
