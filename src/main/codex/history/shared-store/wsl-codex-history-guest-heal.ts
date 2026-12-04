import { watch } from 'node:fs'
import { errnoCodeOrUnknown } from '../../../../shared/errors/errno-code'
import { buildWslCodexAppServerCommand } from '../../../codex-cli/wsl-codex-command'
import { CODEX_SHORT_LIVED_PROBE_APP_SERVER_ARGS } from '../../../codex-cli/codex-read-only-app-server-args'
import {
  runCodexAppServerSession,
  type CodexAppServerRpc
} from '../../app-server/codex-app-server-session'
import { CodexHistoryGuestLock } from './codex-history-guest-lock'
import type { WslCodexHistoryIndexerFence } from './wsl-codex-history-indexer-fence'
import { FOREGROUND_DB } from './wsl-codex-history-publication'
import type { WslHistoryResponse, WslHistoryResult } from './wsl-codex-history-protocol'

const WATCH_LIMIT_ERRORS = new Set(['ENOSPC', 'EMFILE', 'ENFILE'])

function watchHealPreemption(signal: AbortSignal, preempt: () => void) {
  try {
    const watcher = watch(FOREGROUND_DB, { signal }, preempt)
    watcher.on('error', (error) => {
      if (!WATCH_LIMIT_ERRORS.has(errnoCodeOrUnknown(error))) {
        preempt()
      }
      watcher.close()
    })
    return watcher
  } catch (error) {
    if (!WATCH_LIMIT_ERRORS.has(errnoCodeOrUnknown(error))) {
      throw error
    }
    // The batch can still release publication ownership normally without a wake signal.
    return undefined
  }
}

export type GuestHealBatch = {
  rpc: CodexAppServerRpc
  signal: AbortSignal
  finish(): void
  clearing?: Promise<void>
}

export async function serveHealBatch(
  id: number,
  storeHome: string,
  timeoutMs: number,
  batches: Map<number, GuestHealBatch>,
  request: AbortSignal,
  send: (response: WslHistoryResponse) => void,
  indexerRetired: () => void,
  fence: WslCodexHistoryIndexerFence
): Promise<WslHistoryResult> {
  const foreground = new CodexHistoryGuestLock(FOREGROUND_DB)
  const preempted = new AbortController()
  const signal = AbortSignal.any([request, preempted.signal])
  const preempt = (): void => {
    if (!signal.aborted) {
      preempted.abort()
      send({ id, event: 'preempt' })
    }
  }
  try {
    // Observe foreground ownership before the first read, while publication is already held.
    const watcher = watchHealPreemption(signal, preempt)
    let launchToken: string | undefined
    let disarmed = false
    try {
      if ((await foreground.run(async () => true)) === null) {
        preempt()
      }
      signal.throwIfAborted()
      const { args, token } = await fence.prepareLaunch(
        buildWslCodexAppServerCommand(storeHome, CODEX_SHORT_LIVED_PROBE_APP_SERVER_ARGS)
      )
      launchToken = token
      await runCodexAppServerSession(
        {
          command: process.execPath,
          args,
          cliPath: null,
          timeoutMs,
          signal,
          usePortableSupervisor: true,
          resolveMissingWriterGroup: () => {
            const group = fence.disarmBatch(token)
            disarmed = true
            return group
          }
        },
        async (rpc) => {
          const done = Promise.withResolvers<void>()
          batches.set(id, { rpc, signal, finish: done.resolve })
          send({ id, event: 'ready' })
          await done.promise
        }
      )
      return { result: 'healed' }
    } finally {
      if (launchToken && !disarmed) {
        try {
          fence.disarmBatch(launchToken)
        } catch {
          // Transient fence contention leaves canPublish to fence any committed writer.
        }
      }
      indexerRetired()
      await batches.get(id)?.clearing?.catch(() => {})
      batches.get(id)?.finish()
      batches.delete(id)
      watcher?.close()
    }
  } catch (error) {
    if (signal.aborted) {
      return { result: 'stopped' }
    }
    throw error
  } finally {
    foreground.close()
  }
}
