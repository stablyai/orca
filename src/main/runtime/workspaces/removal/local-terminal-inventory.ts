import type { PtyHost } from '../../terminal/lifecycle/pty-host-contract'
import { toPtySweepRefusal } from './unstopped-pty-verification'
import { isHostShuttingDown } from '../../../host/host-shutdown-state'
import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'

let checking: Promise<boolean> | undefined

// The fallback sees only its own shells. Share one endpoint scan across concurrent cleanup checks.
async function checkUnlistedTerminals(): Promise<boolean> {
  const { mayHaveUnadoptedDaemon } =
    await import('../../../daemon/providers/lifecycle/daemon-provider-state')
  return mayHaveUnadoptedDaemon()
}

export async function verifyLocalTerminalInventory(
  host: Partial<Pick<PtyHost, 'ptyController'>> | undefined,
  worktreeId?: string,
  allowUnverifiedStop = false
): Promise<void> {
  await host?.ptyController?.awaitLocalPtyProviderStartup?.()
  if (allowUnverifiedStop && !isHostShuttingDown()) {
    return
  }
  checking ??= withTimeout(
    checkUnlistedTerminals().catch(() => true),
    3000,
    true
  ).finally(() => {
    checking = undefined
  })
  if ((await checking) || isHostShuttingDown()) {
    if (worktreeId) {
      throw toPtySweepRefusal(worktreeId, new Error('Could not check running terminals'))
    }
    throw new Error('Could not check running terminals. Try again.')
  }
}
