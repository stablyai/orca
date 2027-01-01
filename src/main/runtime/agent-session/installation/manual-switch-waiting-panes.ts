import { withTimeoutResult } from '#shared/concurrency/promise-timeout-fallback'
import { SPLIT_PANE_START_TIMEOUT_MS } from '../../terminal/launch/terminal-split-wait-timeout'
import { isResumeAccountFailure } from '#shared/terminal/pty/lifecycle/pane-attach-only-view'
import { parsePaneKey } from '#shared/workspace-layout/stable-pane-id'
import { savedResumeRecord } from '../../../pty/host-env/saved-resume-record'
import { keptPaneChat } from '../../terminal/launch/claude-kept-pane'
import type { Batch, Pick } from './manual-switch-selection'

const prefix = 'waiting:'
export const isWaitingPane = (id: string) => id.startsWith(prefix)

/** Terminals that did not start because their own account is gone or signed out. A move starts them. */
export function discoverWaitingPanes(
  { runtime, provider, route: target }: Pick,
  batch: Batch,
  counted?: Iterable<string>
) {
  if (provider !== 'claude') {
    return
  }
  const { startStatuses } = runtime.parts.records.paneStarts
  const waits = (paneKey: string) => {
    const start = startStatuses.peek(paneKey)
    return start?.status === 'failed' && isResumeAccountFailure(start.reason)
  }
  const inspect = async (paneKey: string, starting?: boolean) => {
    const saved = savedResumeRecord(runtime.parts.host.requireStore(), paneKey)
    const pane = parsePaneKey(paneKey)
    if (!waits(paneKey) || !pane || !saved || saved.connectionId) {
      return
    }
    const key = saved.providerSession.id
    // Accepting ends Keep, so only the question can still read which account it kept.
    const kept = starting ? undefined : await keptPaneChat(runtime, paneKey)
    if (!starting && (kept?.session.id !== key || kept.chat.accountId === target)) {
      return
    }
    const run = async () => {
      const start = runtime.parts.restoredPanes.ensureRestoredPaneStarted(
        { worktreeId: saved.worktreeId, ...pane },
        { byLayoutCommand: true, wslUserAct: true }
      )
      const result = await withTimeoutResult(start, SPLIT_PANE_START_TIMEOUT_MS)
      return result.ok && result.value ? undefined : ('unconfirmed' as const)
    }
    return { key, live: false, run }
  }
  const ids = counted ?? Array.from(startStatuses.entries(), ([paneKey]) => prefix + paneKey)
  for (const id of ids) {
    const paneKey = id.slice(prefix.length)
    if (waits(paneKey)) {
      batch.rows.set(id, (starting) => inspect(paneKey, starting))
    }
  }
  const { stayed } = batch
  batch.stayed = (id) =>
    isWaitingPane(id) ? waits(id.slice(prefix.length)) : stayed?.(id) !== false
}
