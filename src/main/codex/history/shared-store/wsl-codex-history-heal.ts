import type { WslGuestHelperChannel } from '../../../wsl/execution/wsl-guest-node-helper'
import { runCodexAppServerSession } from '../../app-server/codex-app-server-session'
import { CODEX_SHORT_LIVED_PROBE_APP_SERVER_ARGS } from '../../../codex-cli/codex-read-only-app-server-args'
import { buildWslCodexAppServerArgs } from '../../../codex-cli/wsl-codex-command'
import { resolveWslExecutablePathAsync } from '../../../wsl/execution/wsl-executable-path'
import type { CodexThreadReadPassOutcome } from '../index/codex-session-index-heal'
import { healCodexIndexPendingRollouts } from './codex-account-history-index'
import {
  historyGuestArgs,
  type WslHistoryGuestDependencies,
  type WslHistoryStore
} from './wsl-codex-history-guest'

type HealBatch = { channel: WslGuestHelperChannel; signal: AbortSignal; holdsLock: () => boolean }

async function withGuestHealBatch(
  target: WslHistoryStore,
  dependencies: WslHistoryGuestDependencies,
  stop: AbortSignal,
  timeoutMs: number,
  run: (batch: HealBatch) => Promise<CodexThreadReadPassOutcome>
): Promise<CodexThreadReadPassOutcome> {
  if (stop.aborted) {
    return 'stopped'
  }
  const owner = new AbortController()
  const signal = AbortSignal.any([stop, owner.signal])
  const opening = new AbortController()
  const abortOpening = (): void => opening.abort()
  stop.addEventListener('abort', abortOpening, { once: true })
  let control = ''
  let closing = false
  let exited = false
  let channel: WslGuestHelperChannel | undefined
  try {
    channel = await dependencies.runCancellableHelper({
      ...historyGuestArgs(target, dependencies, 'heal'),
      timeoutMs: timeoutMs + 10_000,
      maxOutputBytes: 1024,
      signal: opening.signal,
      onStdout: (chunk) => {
        control = (control + chunk.toString('utf8')).slice(-64)
        if (control.includes('preempt\n')) {
          owner.abort()
        }
      }
    })
    const onExit = (): void => {
      exited = true
      if (!closing) {
        owner.abort()
      }
    }
    void channel.result.then(onExit, onExit)
    if (!(await channel.ready) || signal.aborted) {
      return 'stopped'
    }
    stop.removeEventListener('abort', abortOpening)
    const outcome = await run({ channel, signal, holdsLock: () => !exited })
    closing = true
    channel.close()
    await channel.result
    return signal.aborted ? 'stopped' : outcome
  } finally {
    stop.removeEventListener('abort', abortOpening)
    channel?.close()
  }
}

/** Release publication ownership between batches and yield to a launch from any profile. */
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
  let batch: HealBatch | undefined
  const runBatch = async (
    run: () => Promise<CodexThreadReadPassOutcome>,
    timeoutMs: number
  ): Promise<CodexThreadReadPassOutcome> =>
    withGuestHealBatch(target, dependencies, signal, timeoutMs, async (current) => {
      batch = current
      try {
        return await run()
      } finally {
        batch = undefined
      }
    })
  const writeMarkers = async (current: HealBatch, names: readonly string[]): Promise<void> => {
    if (current.holdsLock()) {
      await current.channel.write(`${JSON.stringify(names)}\n`).catch((error: unknown) => {
        controller.abort(error)
      })
    }
  }
  const healed = await healCodexIndexPendingRollouts({
    storeHome: target.storeHome,
    rolloutNames: rollouts,
    clear: async (names) => {
      if (names.length === 0) {
        return
      }
      if (batch) {
        await writeMarkers(batch, names)
      } else {
        const outcome = await withGuestHealBatch(
          target,
          dependencies,
          signal,
          30_000,
          async (current) => {
            await writeMarkers(current, names)
            return 'completed'
          }
        )
        if (outcome !== 'completed') {
          controller.abort()
        }
      }
    },
    options: {
      buildInvocation: (_home, timeoutMs) => ({ command, args, cliPath: null, timeoutMs }),
      runSession: async (invocation, body) => {
        await dependencies.requireRunning(target.distro)
        return runCodexAppServerSession({ ...invocation, signal: batch?.signal ?? signal }, body)
      },
      runBatch,
      shouldStop: () => signal.aborted || batch?.signal.aborted === true
    }
  })
  return healed && !signal.aborted
}
