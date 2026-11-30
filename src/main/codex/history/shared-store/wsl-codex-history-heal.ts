import { runCodexAppServerSession } from '../../app-server/codex-app-server-session'
import { CODEX_SHORT_LIVED_PROBE_APP_SERVER_ARGS } from '../../../codex-cli/codex-read-only-app-server-args'
import { buildWslCodexAppServerArgs } from '../../../codex-cli/wsl-codex-command'
import { resolveWslExecutablePathAsync } from '../../../wsl/execution/wsl-executable-path'
import { healCodexIndexPendingRollouts } from './codex-account-history-index'
import {
  historyGuestArgs,
  type WslHistoryGuestDependencies,
  type WslHistoryStore
} from './wsl-codex-history-guest'

/** Keep the guest publication lock until the app-server reads and marker cleanup finish. */
export async function healWslCodexHistory(
  target: WslHistoryStore,
  rollouts: readonly string[],
  dependencies: WslHistoryGuestDependencies,
  controller: AbortController
): Promise<boolean> {
  const { signal } = controller
  const command = await resolveWslExecutablePathAsync()
  const args = buildWslCodexAppServerArgs(
    target.distro,
    target.storeHome,
    CODEX_SHORT_LIVED_PROBE_APP_SERVER_ARGS
  )
  const guard = await dependencies.runCancellableHelper({
    ...historyGuestArgs(target, dependencies, 'heal'),
    signal
  })
  let closing = false
  const onExit = (): void => {
    if (!closing) {
      controller.abort()
    }
  }
  void guard.result.then(onExit, onExit)
  try {
    if (!(await guard.ready) || signal.aborted) {
      return false
    }
    const healed = await healCodexIndexPendingRollouts({
      storeHome: target.storeHome,
      rolloutNames: rollouts,
      clear: async (names) => {
        if (names.length > 0 && !signal.aborted) {
          await guard.write(`${JSON.stringify(names)}\n`).catch((error: unknown) => {
            controller.abort(error)
          })
        }
      },
      options: {
        buildInvocation: (_home, timeoutMs) => ({ command, args, cliPath: null, timeoutMs }),
        runSession: async (invocation, body) => {
          await dependencies.requireRunning(target.distro)
          return runCodexAppServerSession({ ...invocation, signal }, body)
        },
        shouldStop: () => signal.aborted
      }
    })
    closing = true
    guard.close()
    await guard.result
    return healed && !signal.aborted
  } finally {
    guard.close()
  }
}
