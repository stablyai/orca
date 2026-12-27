import { release } from 'node:os'
import { diagnosticsJson, resolveOrcaVersion } from '../connector-cloud/connector-diagnostics'
import type { IMessageCard, IMessageProblem } from '../../shared/connector-imessage-contract'
import type { Transport } from './imessage-transport'

type Reason =
  | IMessageProblem
  | 'permission'
  | 'signed-out'
  | 'delivery-unknown'
  | 'reader-paused'
  | 'account-check'
  | 'read-failed'
  | 'busy'
export type Positions = { baseline: number; cursor: number; pending: number }
type Retry = {
  failures: number
  retryAt: number
  checked: number
  interval: number
  automatic: boolean
  awaitingSend: boolean
}

function version(raw: string | undefined) {
  return raw?.match(/^\d{1,4}\.\d{1,4}\.\d{1,4}(?=$|[-+])/u)?.[0] ?? 'unknown'
}

export function createIMessageDiagnostics(now: () => number) {
  // Capture categories at the source. No raw exceptions, IDs or Messages fields.
  const recentErrors: { at: string; reason: Reason }[] = []
  function record(reason: Reason) {
    recentErrors.push({ at: new Date(now()).toISOString(), reason })
    if (recentErrors.length > 20) {
      recentErrors.shift()
    }
  }
  async function snapshot(
    call: Transport,
    generation: string,
    current: () => { card: IMessageCard; retry: Retry }
  ) {
    const { positions } = await call({ kind: 'positions', generation })
    const { card, retry } = current()
    const at = now()
    return diagnosticsJson({
      schemaVersion: 1,
      generatedAt: new Date(at).toISOString(),
      platform: process.platform,
      arch: process.arch,
      orcaVersion: version(resolveOrcaVersion()),
      osVersion: version(release()),
      nodeVersion: version(process.versions.node),
      electronVersion: version(process.versions.electron),
      sqliteVersion: version(process.versions.sqlite),
      mode: card.dedicated ? 'separate-account' : 'self-chat',
      state: card.status,
      reason: card.deliveryUnknown
        ? 'delivery-unknown'
        : (card.problem ?? (card.status === 'connected' ? null : card.status)),
      positions: positions
        ? { baseline: positions.baseline, cursor: positions.cursor, pending: positions.pending }
        : null,
      lastErrorKind: recentErrors.at(-1)?.reason ?? null,
      recentErrors,
      retry: {
        consecutiveSendFailures: retry.failures,
        awaitingSend: retry.awaitingSend,
        nextSendInMs: retry.retryAt > at ? retry.retryAt - at : null,
        checkIntervalMs: retry.automatic ? retry.interval : null,
        nextCheckInMs: retry.automatic ? Math.max(0, retry.checked + retry.interval - at) : null
      }
    })
  }
  return { record, snapshot }
}
