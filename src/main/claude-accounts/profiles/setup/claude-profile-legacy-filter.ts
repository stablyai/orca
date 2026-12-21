import { isDeepStrictEqual as deepEq } from 'node:util'
import { withoutByteOrderMark as stripBom } from '../../../../shared/text/byte-order-mark'
import * as mk from '../claude-profile-marker'
import * as priv from './claude-profile-private-settings'
import * as ps from './claude-profile-settings'

export type LegacySurface = 'settings.json' | 'settings.local.json'
type Rec = Record<string, unknown>
type Kind = 'noop' | 'replace' | 'delete'
type Done = { kind: Kind; nextText?: string; nextRecord: Rec; outcome: 'unchanged' | 'synced' }
export type LegacyPlan = { kind: 'skip'; outcome: 'absent' } | Done
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
const TOK =
  /[ \t\r\n]*(?:("(?:[^"\\]|\\.)*")|(-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)|(true|false|null)|([{}[\]:,]))/y
const TRAIL_WS = /[ \t\r\n]*$/y
const NUM_PARTS = /^(-?)(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/
const SHA256_RE = /^[0-9a-f]{64}$/
const [ent, fromE, own, isRec] = [Object.entries, Object.fromEntries, Object.hasOwn, mk.isRec]
const ownRec = (o: Rec, k: string) => (own(o, k) && isRec(o[k]) ? o[k] : undefined)
const eqOwn = (o: Rec, k: string, v: unknown) => own(o, k) && deepEq(v, o[k])
function canonicalDecimal(token: string): string {
  const m = NUM_PARTS.exec(token)
  const [, sign = '', intPart = '', frac = '', exp = '0'] = m ?? []
  const c = `${intPart}${frac}`
  const s = c.search(/[^0]/)
  let e = s < 0 ? 0 : c.length
  while (e > s && c.charCodeAt(e - 1) === 48) {
    e--
  }
  const expV = BigInt(exp) - BigInt(frac.length) + BigInt(c.length - e)
  return !m ? '' : s < 0 ? (sign === '-' ? '-0' : '0') : `${sign}${c.slice(s, e)}e${expV}`
}
function isLossyJsonNumber(t: string): boolean {
  const n = Number(t)
  const ok = Number.isFinite(n) && (!Number.isInteger(n) || Number.isSafeInteger(n))
  const raw = ok ? canonicalDecimal(t) : ''
  return !raw || raw !== canonicalDecimal(String(n))
}
export function parseStrictProfileJson(raw: Buffer): Rec {
  let [clean, parsed]: [string, unknown] = ['', null]
  try {
    clean = stripBom(utf8.decode(raw))
    parsed = JSON.parse(clean)
  } catch {
    throw mk.err('unreadable', 'Invalid JSON')
  }
  mk.req(isRec(parsed), 'unreadable', 'Expected object')
  const stk: (Set<string> | null)[] = []
  let [pos, expectKey] = [0, false]
  const next = () => ((TOK.lastIndex = pos), TOK.exec(clean))
  for (let m: RegExpExecArray | null; pos < clean.length && (m = next());) {
    pos = TOK.lastIndex
    const [, str, num, , p] = m
    const top = stk.at(-1)
    if (p) {
      const pop = (p === '}' || p === ']') && stk.pop()
      void (p === '{' ? stk.push(new Set()) : p === '[' ? stk.push(null) : pop)
      expectKey = p === '{' || Boolean(top && p === ',')
    } else if (str && top && expectKey) {
      const key = String(JSON.parse(str))
      mk.req(!top.has(key), 'unreadable', 'Duplicate key')
      void (top.add(key), (expectKey = false))
    } else if (num) {
      mk.req(!isLossyJsonNumber(num), 'unreadable', 'Lossy number')
    }
  }
  TRAIL_WS.lastIndex = pos
  mk.req(TRAIL_WS.test(clean) && stk.length === 0, 'unreadable', 'Invalid JSON')
  return parsed
}
const okSl = ([s, x]: [string, unknown]) =>
  s === 'copied' ? typeof x === 'string' && SHA256_RE.test(x) : s === 'pending' && x === true
const okEnt = ([k, x]: [string, unknown]) =>
  typeof x === 'string' ? SHA256_RE.test(x) : k === 'statusLine' && isRec(x) && ent(x).every(okSl)
export const isValidSyncLedger = (v: unknown): v is Rec => isRec(v) && ent(v).every(okEnt)
export const validateSyncLedger = (v: unknown): Rec => (
  mk.req(isValidSyncLedger(v), 'unreadable', 'Invalid sync ledger'),
  v
)
type PlanFn = (s: LegacySurface, c?: Buffer, p?: Buffer, y?: Buffer, d?: boolean) => LegacyPlan
export const planLegacySettingsMigration: PlanFn = (surface, curRaw, perRaw, syncRaw, defer) => {
  const pJ = (b?: Buffer) => (b ? parseStrictProfileJson(b) : null)
  const [cur, per, local] = [pJ(curRaw), pJ(perRaw), surface === 'settings.local.json']
  const sync = syncRaw ? validateSyncLedger(pJ(syncRaw)) : null
  if (local && !per) {
    return { kind: 'skip', outcome: 'absent' }
  }
  const [pObj, defs] = [per ?? {}, priv.selectSharedSettings(per ?? {})]
  const [digs, pm] = [ps.digestSettings(defs), ownRec(pObj, 'mcpServers')]
  const legEnv = ps.legacyEnvDigests(own(pObj, 'env') ? pObj.env : undefined)
  const leg = { env: legEnv, mcpServers: pm ? ps.digestValue(pm) : undefined }
  const sl = sync && own(sync, 'statusLine') ? sync.statusLine : undefined
  const [copied, nextRecord]: [unknown, Rec] = [isRec(sl) ? sl.copied : sl, { ...digs }]
  const noop = (): LegacyPlan => ({ kind: 'noop', nextRecord, outcome: 'unchanged' })
  const finish = (acct: Rec, next: Rec, allowDel = false): LegacyPlan => {
    void (defer && next.hooks !== acct.hooks && ps.syncUserHooks(next, acct))
    const cp = typeof copied === 'string' ? copied : undefined
    const setSl = () => (nextRecord.statusLine = ps.syncStatusLine(pObj, acct, next, cp, !!defer))
    void ((defer || isRec(sl)) && setSl())
    const empty = !Object.keys(next).length
    const eq = Boolean(cur && JSON.stringify(next) === JSON.stringify(cur))
    const del: Done = { kind: 'delete', nextRecord, outcome: 'synced' }
    const rep: Done = { ...del, kind: 'replace', nextText: `${JSON.stringify(next, null, 2)}\n` }
    return allowDel && empty ? del : (!cur && local && empty) || eq ? noop() : rep
  }
  if (!cur) {
    return !per || (local && !Object.keys(defs).length) ? noop() : finish({}, { ...defs })
  }
  if (local && perRaw && curRaw?.equals(perRaw)) {
    return finish(cur, { ...defs }, true)
  }
  const cm = ownRec(cur, 'mcpServers')
  let base = cur
  if (!local) {
    const keep = ([k, v]: [string, unknown]) => !(priv.isPrivateSetting(k) && eqOwn(pObj, k, v))
    const out = new Map(ent(cur).filter(keep))
    const [cEnv, pEnv] = [ownRec(cur, 'env'), ownRec(pObj, 'env')]
    if (cEnv && pEnv) {
      const [entries, pKeys] = [ent(cEnv), new Set(Object.keys(priv.privateClaudeEnv(cEnv)))]
      const kept = entries.filter(([k, v]) => !(pKeys.has(k) && eqOwn(pEnv, k, v)))
      void (kept.length || !entries.length ? out.set('env', fromE(kept)) : out.delete('env'))
    }
    const dm = ownRec(defs, 'mcpServers')
    const fix = ([n, v]: [string, unknown]) => [n, own(dm!, n) && eqOwn(pm!, n, v) ? dm![n] : v]
    void (cm && pm && dm && out.set('mcpServers', fromE(ent(cm).map(fix))))
    base = fromE(out)
  }
  if (!sync) {
    return finish(base, { ...base })
  }
  const pres = (value: Rec) => ({ kind: 'present' as const, value })
  const merged = ps.mergeSettings(defs, digs, pres(base), pres(sync), leg)
  const div = cm && pm ? ent(cm).filter(([n, v]) => own(pm, n) && !deepEq(v, pm[n])) : []
  const mMcp = () => fromE([...ent(ownRec(merged, 'mcpServers') ?? {}), ...div])
  void (div.length && (merged.mcpServers = mMcp()))
  return finish(base, merged)
}
