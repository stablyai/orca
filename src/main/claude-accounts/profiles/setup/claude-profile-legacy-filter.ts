import { isDeepStrictEqual } from 'node:util'
import { withoutByteOrderMark } from '../../../../shared/text/byte-order-mark'
import { ClaudeProfileSurfaceError } from '../claude-profile-report'
import * as priv from './claude-profile-private-settings'
import * as ps from './claude-profile-settings'

export type LegacySurface = 'settings.json' | 'settings.local.json'
type Rec = Record<string, unknown>
type PlanDone = {
  kind: 'noop' | 'replace' | 'delete'
  nextText?: string
  nextRecord: Rec
  outcome: 'unchanged' | 'synced'
}
export type LegacyPlan = { kind: 'skip'; outcome: 'absent' } | PlanDone
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
const TOK =
  /[ \t\r\n]*(?:("(?:[^"\\]|\\.)*")|(-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)|(true|false|null)|([{}[\]:,]))/y
const TRAIL_WS = /[ \t\r\n]*$/y
const NUM_PARTS = /^(-?)(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/
const SHA256_RE = /^[0-9a-f]{64}$/
const [ent, fromE, own] = [Object.entries, Object.fromEntries, Object.hasOwn]
const isRec = (v: unknown): v is Rec => typeof v === 'object' && v !== null && !Array.isArray(v)
const ownRec = (o: Rec, k: string) => (own(o, k) && isRec(o[k]) ? o[k] : undefined)
const bad = (m: string) => new ClaudeProfileSurfaceError('unreadable', m)
function req(ok: boolean, m: string): asserts ok {
  if (!ok) {
    throw bad(m)
  }
}
const eqOwn = (o: Rec, k: string, v: unknown) => own(o, k) && isDeepStrictEqual(v, o[k])

function canonicalDecimal(token: string): string | null {
  const m = NUM_PARTS.exec(token)
  if (!m) {
    return null
  }
  const [, sign, intPart, frac = '', exp = '0'] = m
  const c = `${intPart}${frac}`
  let [s, e] = [0, c.length]
  while (s < e && c.charCodeAt(s) === 48) {
    s++
  }
  while (e > s && c.charCodeAt(e - 1) === 48) {
    e--
  }
  const zero = sign === '-' ? '-0' : '0'
  return s === e
    ? zero
    : `${sign}${c.slice(s, e)}e${BigInt(exp) - BigInt(frac.length) + BigInt(c.length - e)}`
}
function isLossyJsonNumber(token: string): boolean {
  const n = Number(token)
  const ok = Number.isFinite(n) && (!Number.isInteger(n) || Number.isSafeInteger(n))
  const raw = ok ? canonicalDecimal(token) : null
  return raw === null || raw !== canonicalDecimal(String(n))
}
export function parseStrictProfileJson(raw: Buffer): Rec {
  let clean: string
  let parsed: unknown
  try {
    clean = withoutByteOrderMark(utf8.decode(raw))
    parsed = JSON.parse(clean)
  } catch {
    throw bad('Invalid JSON')
  }
  req(isRec(parsed), 'Expected object')
  const stk: (Set<string> | null)[] = []
  let [pos, expectKey] = [0, false]
  while (pos < clean.length) {
    TOK.lastIndex = pos
    const m = TOK.exec(clean)
    if (!m) {
      break
    }
    pos = TOK.lastIndex
    const [, str, num, , p] = m
    const top = stk.at(-1)
    if (p) {
      const pop = (p === '}' || p === ']') && stk.pop()
      void (p === '{' ? stk.push(new Set()) : p === '[' ? stk.push(null) : pop)
      expectKey = p === '{' || Boolean(top && p === ',')
    } else if (str && top && expectKey) {
      const key = String(JSON.parse(str))
      req(!top.has(key), 'Duplicate key')
      top.add(key)
      expectKey = false
    } else if (num) {
      req(!isLossyJsonNumber(num), 'Lossy number')
    }
  }
  TRAIL_WS.lastIndex = pos
  req(TRAIL_WS.test(clean) && stk.length === 0, 'Invalid JSON')
  return parsed
}
const okSl = ([s, x]: [string, unknown]) =>
  s === 'copied' ? typeof x === 'string' && SHA256_RE.test(x) : s === 'pending' && x === true
export const isValidSyncLedger = (v: unknown): v is Rec =>
  isRec(v) &&
  ent(v).every(([k, x]) =>
    typeof x === 'string' ? SHA256_RE.test(x) : k === 'statusLine' && isRec(x) && ent(x).every(okSl)
  )
export function validateSyncLedger(value: unknown): Rec {
  req(isValidSyncLedger(value), 'Invalid sync ledger')
  return value
}
export function planLegacySettingsMigration(
  surface: LegacySurface,
  curRaw: Buffer | undefined,
  perRaw: Buffer | undefined,
  syncRaw: Buffer | undefined,
  defer: boolean
): LegacyPlan {
  const cur = curRaw ? parseStrictProfileJson(curRaw) : null
  const per = perRaw ? parseStrictProfileJson(perRaw) : null
  const sync = syncRaw ? validateSyncLedger(parseStrictProfileJson(syncRaw)) : null
  const local = surface === 'settings.local.json'
  if (local && !per) {
    return { kind: 'skip', outcome: 'absent' }
  }
  const [pObj, defs] = [per ?? {}, priv.selectSharedSettings(per ?? {})]
  const [digs, pMcp] = [ps.digestSettings(defs), ownRec(pObj, 'mcpServers')]
  const leg = {
    env: ps.legacyEnvDigests(own(pObj, 'env') ? pObj.env : undefined),
    mcpServers: pMcp ? ps.digestValue(pMcp) : undefined
  }
  const sl = sync && own(sync, 'statusLine') ? sync.statusLine : undefined
  const [copied, nextRecord]: [unknown, Rec] = [isRec(sl) ? sl.copied : sl, { ...digs }]
  const noop = (): LegacyPlan => ({ kind: 'noop', nextRecord, outcome: 'unchanged' })
  const finish = (acct: Rec, next: Rec, allowDel = false): LegacyPlan => {
    void (defer && next.hooks !== acct.hooks && ps.syncUserHooks(next, acct))
    if (defer || isRec(sl)) {
      const c = typeof copied === 'string' ? copied : undefined
      nextRecord.statusLine = ps.syncStatusLine(pObj, acct, next, c, defer)
    }
    if (allowDel && !Object.keys(next).length) {
      return { kind: 'delete', nextRecord, outcome: 'synced' }
    }
    const emptyLoc = !cur && local && !Object.keys(next).length
    if (emptyLoc || (cur && JSON.stringify(next) === JSON.stringify(cur))) {
      return noop()
    }
    const nextText = `${JSON.stringify(next, null, 2)}\n`
    return { kind: 'replace', nextText, nextRecord, outcome: 'synced' }
  }
  if (!cur) {
    return !per || (local && !Object.keys(defs).length) ? noop() : finish({}, { ...defs })
  }
  if (local && perRaw && curRaw?.equals(perRaw)) {
    return finish(cur, { ...defs }, true)
  }
  let base = cur
  if (!local) {
    const keepTop = ([k, v]: [string, unknown]) => !(priv.isPrivateSetting(k) && eqOwn(pObj, k, v))
    const out = new Map(ent(cur).filter(keepTop))
    const [cEnv, pEnv] = [ownRec(cur, 'env'), ownRec(pObj, 'env')]
    if (cEnv && pEnv) {
      const [entries, pKeys] = [ent(cEnv), new Set(Object.keys(priv.privateClaudeEnv(cEnv)))]
      const kept = entries.filter(([k, v]) => !(pKeys.has(k) && eqOwn(pEnv, k, v)))
      void (kept.length || !entries.length ? out.set('env', fromE(kept)) : out.delete('env'))
    }
    const [cMcp, dMcp] = [ownRec(cur, 'mcpServers'), ownRec(defs, 'mcpServers')]
    if (cMcp && pMcp && dMcp) {
      const fix = ([n, v]: [string, unknown]) => [
        n,
        own(dMcp, n) && eqOwn(pMcp, n, v) ? dMcp[n] : v
      ]
      out.set('mcpServers', fromE(ent(cMcp).map(fix)))
    }
    base = fromE(out)
  }
  if (!sync) {
    return finish(base, { ...base })
  }
  const pres = (value: Rec) => ({ kind: 'present' as const, value })
  const merged = ps.mergeSettings(defs, digs, pres(base), pres(sync), leg)
  const cMcp = ownRec(cur, 'mcpServers')
  const isDiv = ([n, v]: [string, unknown]) =>
    Boolean(pMcp && own(pMcp, n) && !isDeepStrictEqual(v, pMcp[n]))
  const div = cMcp && pMcp ? ent(cMcp).filter(isDiv) : []
  if (div.length) {
    merged.mcpServers = fromE([...ent(ownRec(merged, 'mcpServers') ?? {}), ...div])
  }
  return finish(base, merged)
}
