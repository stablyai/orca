import type { PtyProcessInfo } from '../pty/process-info'
import { RexControl } from './rex-control'
import type { IPtyProvider } from '../pty/provider-contract'
import type { RexSessionStore } from './rex-session-store'
import { inspectRexRecord } from './rex-inspect-record'
import { recoverRexFreshIntents } from './rex-fresh-recovery'
import { recoverRexRetirement } from './rex-retirement-recovery'

export async function listRexProcesses(
  endpoint: string,
  store: RexSessionStore,
  opts: Parameters<IPtyProvider['listProcesses']>[0],
  deadline: number,
  signal: AbortSignal
): Promise<PtyProcessInfo[]> {
  await recoverRexFreshIntents(endpoint, store, opts?.ptyIds, signal)
  signal.throwIfAborted()
  const records = await store.list(opts)
  signal.throwIfAborted()
  if (!records.length) {
    return []
  }
  if (deadline <= Date.now()) {
    throw new Error('Rex inventory deadline elapsed')
  }
  const ctl = await RexControl.connect(endpoint, signal)
  const abort = () => ctl.close()
  signal.addEventListener('abort', abort, { once: true })
  try {
    const result: PtyProcessInfo[] = []
    for (const record of records) {
      signal.throwIfAborted()
      const pending = await store.retirements.read(record)
      if (pending && (await recoverRexRetirement(ctl, store, record, deadline))) {
        continue
      }
      await store.retirements.assertAvailable(record)
      const entry = await inspectRexRecord(ctl, record)
      await store.retirements.assertAvailable(record)
      if (entry) {
        const current = await store.list({ ptyIds: [record.id] })
        if (current.length) {
          if (current[0].incarnationId !== record.incarnationId) {
            throw new Error('Rex inventory identity changed')
          }
          result.push(entry)
        }
      }
    }
    signal.throwIfAborted()
    return result
  } finally {
    signal.removeEventListener('abort', abort)
    ctl.close()
  }
}
