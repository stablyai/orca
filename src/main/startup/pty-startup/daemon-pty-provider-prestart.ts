import { initDaemonPtyProvider } from '../../daemon/providers/lifecycle/daemon-provider-init'
import { resolveTerminalSpawnAdmissionMode } from '../../daemon/admission/terminal-spawn-admission-mode'

type PrestartedDaemonInit = {
  promise: Promise<void>
  controller: AbortController
}

type DaemonInitPolicy = Parameters<typeof initDaemonPtyProvider>[1]

let prestartedDaemonInit: PrestartedDaemonInit | null = null

/** Overlap daemon adoption with ready-foundation work on macOS/Linux desktop. */
export function prestartDaemonPtyProvider(isServeMode: boolean): void {
  if (prestartedDaemonInit || process.platform === 'win32' || isServeMode) {
    return
  }
  const controller = new AbortController()
  const promise = initDaemonPtyProvider(controller.signal, {
    macosLoginSessionWatch: process.platform === 'darwin',
    spawnAdmission: resolveTerminalSpawnAdmissionMode()
  })
  // Prevent unhandledRejection if daemon fails before startup services await it.
  promise.catch(() => {})
  prestartedDaemonInit = { promise, controller }
}

/** Consume any prestarted daemon init, forwarding abort, or start a fresh one. */
export async function awaitPrestartedOrInitDaemonPtyProvider(
  signal: AbortSignal,
  policy: DaemonInitPolicy
): Promise<void> {
  const prestarted = prestartedDaemonInit
  prestartedDaemonInit = null
  if (!prestarted) {
    await initDaemonPtyProvider(signal, policy)
    return
  }
  if (signal.aborted) {
    prestarted.controller.abort()
  } else {
    signal.addEventListener('abort', () => prestarted.controller.abort(), { once: true })
  }
  await prestarted.promise
}
