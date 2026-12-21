import * as flt from './claude-profile-legacy-filter'

export const CLEANUP_MAX_BYTES = 4 * 1024 * 1024
export const SURFACES: readonly flt.LegacySurface[] = ['settings.json', 'settings.local.json']
export type SurfaceBaseline = { target: string; sync: string }
export type ValidationDecision = 'pending' | 'validated' | 'rejected'
export type ActiveOp = {
  surface: flt.LegacySurface
  kind: 'replace' | 'delete' | 'sync-only'
  step: 'target' | 'sync'
  stage: 'armed' | 'disarming' | 'committed'
  expectedTarget: string
  expectedSync: string
  stageSnap?: string
  validationDecision?: ValidationDecision
  nextSync: Record<string, unknown>
}
export type TxRecord = {
  version: 1
  txId: string
  homeIdentity: string
  status: 'active' | 'done'
  baseline: Record<flt.LegacySurface, SurfaceBaseline>
  surfaces: Record<flt.LegacySurface, 'pending' | 'done' | 'conflict'>
  op: ActiveOp | null
}
const PRESENT_RE = /^\d+:\d+:\d+:[0-9a-f]{64}$/
const [TX_K, BASE_K, SURF_K] = [
  new Set('version txId homeIdentity status baseline surfaces op'.split(' ')),
  new Set(['target', 'sync']),
  new Set<string>(SURFACES)
]
const OP_K = new Set(
  'surface kind step stage expectedTarget expectedSync stageSnap validationDecision nextSync'.split(
    ' '
  )
)
const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)
const hasK = (o: Record<string, unknown>, s: ReadonlySet<string>) =>
  Object.keys(o).every((k) => s.has(k))
const isStr = (v: unknown, re: RegExp): v is string => typeof v === 'string' && re.test(v)
const isSurf = (v: unknown): v is flt.LegacySurface =>
  v === 'settings.json' || v === 'settings.local.json'
export const isPresent = (s: string): boolean => {
  const sz = PRESENT_RE.test(s) ? Number(s.split(':')[2]) : -1
  return Number.isSafeInteger(sz) && sz >= 0 && sz <= CLEANUP_MAX_BYTES
}
const isPres = (v: unknown): v is string => typeof v === 'string' && isPresent(v)
const isKnown = (v: unknown): v is string => v === 'absent' || isPres(v)
const isSnap = (v: unknown): v is string => v === 'unestablished' || isKnown(v)
const idOf = (s: unknown) => (isPres(s) ? `${s.split(':')[0]}:${s.split(':')[1]}` : null)
export const snapsEqual = (a: string, b: string) => a !== 'unestablished' && a === b

function isValidOp(o: unknown, base: Record<string, unknown>): o is ActiveOp {
  if (!isObj(o) || !hasK(o, OP_K) || !flt.isValidSyncLedger(o.nextSync)) {
    return false
  }
  const { surface: sf, kind: k, step: st, stage: sg, expectedTarget: et, expectedSync: es } = o
  const [ss, dec, hasS, hasD] = [
    o.stageSnap,
    o.validationDecision,
    o.stageSnap !== undefined,
    o.validationDecision !== undefined
  ]
  const f1 = isSurf(sf) && isStr(k, /^(replace|delete|sync-only)$/)
  const f2 = f1 && isStr(st, /^(target|sync)$/) && isStr(sg, /^(armed|disarming|committed)$/)
  const rawB = f2 && isKnown(et) && isKnown(es) ? base[sf] : null
  const b = isObj(rawB) ? rawB : null
  if (!b || !isKnown(b.target) || !isKnown(b.sync) || es !== b.sync) {
    return false
  }
  const delEnd = (sg === 'committed' || st === 'sync') && dec !== 'validated'
  const delDec = isPres(et) && isStr(dec, /^(pending|validated|rejected)$/)
  const delOk = delDec && !(st === 'target' && hasS) && !delEnd
  const okSo = !(k === 'sync-only' && st === 'target' && (sg !== 'committed' || hasS))
  const need = sg !== 'committed' && (st === 'sync' || (st === 'target' && k === 'replace'))
  const okStg = (!hasS || isPres(ss)) && need === hasS
  const repSync = isPres(et) && idOf(et) !== idOf(b.sync)
  const tgtOk = st === 'sync' && k === 'replace' ? repSync : et === b.target
  const stgId = isPres(ss) ? idOf(ss) : null
  const noAlias = !stgId || ![idOf(b.target), idOf(b.sync), idOf(et)].includes(stgId)
  return (k === 'delete' ? delOk : !hasD) && okSo && okStg && tgtOk && noAlias
}
export function parseTxRecord(raw: unknown, expHomeId: string): TxRecord | null {
  const h1 = isObj(raw) && hasK(raw, TX_K) && raw.version === 1 && raw.homeIdentity === expHomeId
  const h2 = h1 && isStr(raw.txId, /^[0-9a-f]{16,64}$/) && isStr(raw.homeIdentity, /^\d+:\d+$/)
  const h3 = h2 && isStr(raw.status, /^(active|done)$/)
  if (!h3 || !isObj(raw.baseline) || !isObj(raw.surfaces)) {
    return null
  }
  const { baseline: base, surfaces: surf, op } = raw
  const seen = new Set<string>()
  const okB = (s: flt.LegacySurface) => {
    const b = base[s]
    const ok = isObj(b) && hasK(b, BASE_K) && isSnap(b.target) && isSnap(b.sync)
    const ids = ok ? [idOf(b.target), idOf(b.sync)] : []
    const uniq = ids.every((id) => !id || (!seen.has(id) && Boolean(seen.add(id))))
    return ok && isStr(surf[s], /^(pending|done|conflict)$/) && uniq
  }
  const okM = hasK(base, SURF_K) && hasK(surf, SURF_K) && SURFACES.every(okB)
  const okDone = op === null && SURFACES.every((s) => surf[s] === 'done')
  const okAct = op === null || (isValidOp(op, base) && surf[op.surface] === 'pending')
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: validated above.
  return okM && (raw.status === 'done' ? okDone : okAct) ? (raw as TxRecord) : null
}
