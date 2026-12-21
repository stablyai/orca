import { randomBytes } from 'node:crypto'
import { dirname, join } from 'node:path'
import * as mk from '../claude-profile-marker'
import * as flt from './claude-profile-legacy-filter'

export const CLEANUP_MAX_BYTES = 4 * 1024 * 1024
export const SURFACES: readonly flt.LegacySurface[] = ['settings.json', 'settings.local.json']
export type SurfaceBaseline = { target: string; sync: string }
export type ValidationDecision = 'pending' | 'validated' | 'rejected'
type Surf = flt.LegacySurface
type Rec = Record<string, unknown>
export type ActiveOp = {
  surface: Surf
  kind: 'replace' | 'delete' | 'sync-only'
  step: 'target' | 'sync'
  stage: 'armed' | 'disarming' | 'committed'
  expectedTarget: string
  expectedSync: string
  stageSnap?: string
  validationDecision?: ValidationDecision
  nextSync: Rec
}
export type TxRecord = {
  version: 1
  txId: string
  homeIdentity: string
  status: 'active' | 'done'
  baseline: Record<Surf, SurfaceBaseline>
  surfaces: Record<Surf, 'pending' | 'done' | 'conflict'>
  op: ActiveOp | null
}
export const createTxId = (): string => randomBytes(16).toString('hex')
export const surfErr = mk.err
export function slotsFor(home: string, dir: string, s: Surf) {
  const [p, y] = [s === 'settings.json' ? 's0' : 's1', s.replace('.json', '-sync.json')]
  const [at, sync] = [(n: string) => join(dir, `${p}-${n}`), join(dirname(home), y)]
  return [join(home, s), at('stage'), at('hold'), sync, at('sync-stage'), at('sync-hold')] as const
}
const ID_RE = /^(?:0|[1-9][0-9]*):(?:0|[1-9][0-9]*)$/
const PRESENT_RE = /^(?:0|[1-9][0-9]*):(?:0|[1-9][0-9]*):(?:0|[1-9][0-9]*):[0-9a-f]{64}$/
const ks = (s: string) => new Set(s.split(' '))
const TX_K = ks('version txId homeIdentity status baseline surfaces op')
const [BASE_K, SURF_K] = [ks('target sync'), new Set<string>(SURFACES)]
const OP_K = ks(
  'surface kind step stage expectedTarget expectedSync stageSnap validationDecision nextSync'
)
const isObj = mk.isRec
const hasK = (o: Rec, s: Set<string>) => Object.keys(o).every((k) => s.has(k))
const isStr = (v: unknown, re: RegExp): v is string => typeof v === 'string' && re.test(v)
export const isPresent = (v: unknown): v is string =>
  typeof v === 'string' && PRESENT_RE.test(v) && Number(v.split(':')[2]) <= CLEANUP_MAX_BYTES
const isKnown = (v: unknown): v is string => v === 'absent' || isPresent(v)
const isSnap = (v: unknown): v is string => v === 'unestablished' || isKnown(v)
const idOf = (s: unknown) => (isPresent(s) ? `${s.split(':')[0]}:${s.split(':')[1]}` : null)
export const snapsEqual = (a: string, b: string) => a !== 'unestablished' && a === b
function isValidOp(o: unknown, base: Rec, seen: Set<string>): o is ActiveOp {
  if (!isObj(o) || !hasK(o, OP_K) || !flt.isValidSyncLedger(o.nextSync)) {
    return false
  }
  const { surface: sf, kind: k, step: st, stage: sg, expectedTarget: et, expectedSync: es } = o
  const [ss, dec, hasS] = [o.stageSnap, o.validationDecision, o.stageSnap !== undefined]
  const f1 = isStr(k, /^(replace|delete|sync-only)$/) && isStr(st, /^(target|sync)$/)
  const f2 = f1 && isStr(sg, /^(armed|disarming|committed)$/) && isKnown(et) && isKnown(es)
  const b = f2 && isStr(sf, /^settings(\.local)?\.json$/) && isObj(base[sf]) ? base[sf] : null
  if (!b || !isKnown(b.target) || !isKnown(b.sync) || es !== b.sync) {
    return false
  }
  const badDel = (sg === 'committed' || st === 'sync') && dec !== 'validated'
  const delOk = isPresent(et) && isStr(dec, /^(pending|validated|rejected)$/) && !badDel
  const okDel = k === 'delete' ? delOk && !(st === 'target' && hasS) : dec === undefined
  const okSo = !(k === 'sync-only' && st === 'target' && (sg !== 'committed' || hasS))
  const need = sg !== 'committed' && (st === 'sync' || (st === 'target' && k === 'replace'))
  const [etId, stgId] = [idOf(et), isPresent(ss) ? idOf(ss) : null]
  const repOk = Boolean(etId && !seen.has(etId))
  const tgtOk = st === 'sync' && k === 'replace' ? repOk : et === b.target
  const noAlias = !stgId || (!seen.has(stgId) && stgId !== etId)
  return okDel && okSo && (!hasS || isPresent(ss)) && need === hasS && tgtOk && noAlias
}
export function parseTxRecord(raw: unknown, expHomeId: string): TxRecord | null {
  const h1 = isObj(raw) && hasK(raw, TX_K) && raw.version === 1 && raw.homeIdentity === expHomeId
  const h2 = h1 && isStr(raw.txId, /^[0-9a-f]{16,64}$/) && isStr(raw.homeIdentity, ID_RE)
  const h3 = h2 && isStr(raw.status, /^(active|done)$/)
  if (!h3 || !isObj(raw.baseline) || !isObj(raw.surfaces)) {
    return null
  }
  const { baseline: base, surfaces: surf, op } = raw
  const seen = new Set<string>()
  const okB = (s: Surf) => {
    const b = base[s]
    const ok = isObj(b) && hasK(b, BASE_K) && isSnap(b.target) && isSnap(b.sync)
    const ids = ok ? [idOf(b.target), idOf(b.sync)] : []
    const uniq = ids.every((id) => !id || (!seen.has(id) && Boolean(seen.add(id))))
    return ok && isStr(surf[s], /^(pending|done|conflict)$/) && uniq
  }
  if (!hasK(base, SURF_K) || !hasK(surf, SURF_K) || !SURFACES.every(okB)) {
    return null
  }
  const ok =
    raw.status === 'done'
      ? op === null && SURFACES.every((s) => surf[s] === 'done')
      : op === null || (isValidOp(op, base, seen) && surf[op.surface] === 'pending')
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: validated above.
  return ok ? (raw as TxRecord) : null
}
