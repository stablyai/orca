import { addAbortListener, setMaxListeners } from 'node:events'

const owner = new AbortController()
let verifyOwner: (() => Promise<void>) | undefined
export const daemonRuntimeOwner = owner.signal
setMaxListeners(0, daemonRuntimeOwner)

export function fenceDaemonRuntimeOwner(): void {
  owner.abort(new Error('The runtime no longer owns this profile'))
}

export function onDaemonRuntimeOwnerLoss(listener: () => void): () => void {
  const subscription = addAbortListener(daemonRuntimeOwner, listener)
  return () => subscription[Symbol.dispose]()
}

export function installDaemonRuntimeOwnerVerification(verify: () => Promise<void>): void {
  verifyOwner = verify
}

export async function verifyDaemonRuntimeOwner(): Promise<void> {
  daemonRuntimeOwner.throwIfAborted()
  if (verifyOwner) {
    try {
      await verifyOwner()
    } catch {
      fenceDaemonRuntimeOwner()
    }
    daemonRuntimeOwner.throwIfAborted()
  }
}
