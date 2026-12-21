import { isDeepStrictEqual } from 'node:util'
import { withoutByteOrderMark } from '../../../../shared/text/byte-order-mark'
import { ClaudeProfileSurfaceError } from '../claude-profile-report'
import * as priv from './claude-profile-private-settings'
import * as ps from './claude-profile-settings'

export type LegacySurface = 'settings.json' | 'settings.local.json'
type Rec = Record<string, unknown>
export type LegacyPlan =
  | { kind: 'skip'; outcome: 'absent' }
  | {
      kind: 'noop' | 'replace' | 'delete'
      nextText?: string
      nextRecord: Rec
      outcome: 'unchanged' | 'synced'
    }

const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
const TOK =
  /[ \t\r\n]*(?:("(?:[^"\\]|\\.)*")|(-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)|(true|false|null)|([{}[\]:,]))/y
const TRAIL_WS = /[ \t\r\n]*$/y
const NUM_PARTS = /^(-?)(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/
const SHA256_RE = /^[0-9a-f]{64}$/

const isRec = (v: unknown): v is Rec => typeof v === 'object' && v !== null && !Array.isArray(v)
const ownRec = (o: Rec, k: string): Rec | undefined =>
  Object.hasOwn(o, k) && isRec(o[k]) ? o[k] : undefined
const bad = (m: string) => new ClaudeProfileSurfaceError('unreadable', m)
const eqOwn = (o: Rec, k: string, v: unknown) => Object.hasOwn(o, k) && isDeepStrictEqual(v, o[k])

function canonicalDecimal(token: string): string | null {
  const m = NUM_PARTS.exec(token)
  if (!m) {
    return null
  }
  const [, sign, intPart, frac = '', expPart = '0'] = m
  const digits = `${intPart}${frac}`.replace(/^0+/, '')
  if (!digits) {
    return sign === '-' ? '-0' : '0'
  }
  const trimmed = digits.replace(/0+$/, '')
  const exp = BigInt(expPart) - BigInt(frac.length) + BigInt(digits.length - trimmed.length)
  return `${sign}${trimmed}e${exp}`
}

function isLossyJsonNumber(token: string): boolean {
  const n = Number(token)
  const badInt = /^-?\d+$/.test(token) && !Number.isSafeInteger(n)
  const underflow = n === 0 && /[1-9]/.test(token.split(/[eE]/)[0] ?? '')
  if (!Number.isFinite(n) || badInt || underflow) {
    return true
  }
  const raw = canonicalDecimal(token)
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
  if (!isRec(parsed)) {
    throw bad('Expected object')
  }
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
      void (p === '{'
        ? stk.push(new Set())
        : p === '['
          ? stk.push(null)
          : (p === '}' || p === ']') && stk.pop())
      expectKey = p === '{' || Boolean(top && p === ',')
    } else if (str && top && expectKey) {
      const key = String(JSON.parse(str))
      if (top.has(key)) {
        throw bad('Duplicate key')
      }
      top.add(key)
      expectKey = false
    } else if (num && isLossyJsonNumber(num)) {
      throw bad('Lossy number')
    }
  }
  TRAIL_WS.lastIndex = pos
  if (!TRAIL_WS.test(clean) || stk.length !== 0) {
    throw bad('Invalid JSON')
  }
  return parsed
}

export function isValidSyncLedger(value: unknown): value is Rec {
  if (!isRec(value)) {
    return false
  }
  return Object.entries(value).every(([key, entry]) => {
    if (typeof entry === 'string') {
      return SHA256_RE.test(entry)
    }
    if (key !== 'statusLine' || !isRec(entry)) {
      return false
    }
    return Object.entries(entry).every(([sub, val]) =>
      sub === 'copied'
        ? typeof val === 'string' && SHA256_RE.test(val)
        : sub === 'pending' && val === true
    )
  })
}

export function validateSyncLedger(value: unknown): Rec {
  if (!isValidSyncLedger(value)) {
    throw bad('Invalid sync ledger')
  }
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
  const pObj = per ?? {}
  const defs = priv.selectSharedSettings(pObj)
  const digs = ps.digestSettings(defs)
  const pMcp = ownRec(pObj, 'mcpServers')
  const leg = {
    env: ps.legacyEnvDigests(Object.hasOwn(pObj, 'env') ? pObj.env : undefined),
    mcpServers: pMcp ? ps.digestValue(pMcp) : undefined
  }
  const sl = sync && Object.hasOwn(sync, 'statusLine') ? sync.statusLine : undefined
  const copied = isRec(sl) ? sl.copied : sl
  const nextRecord: Rec = { ...digs }
  const finish = (acct: Rec, next: Rec, allowDel = false): LegacyPlan => {
    void (defer && next.hooks !== acct.hooks && ps.syncUserHooks(next, acct))
    if (defer || isRec(sl)) {
      const c = typeof copied === 'string' ? copied : undefined
      nextRecord.statusLine = ps.syncStatusLine(pObj, acct, next, c, defer)
    }
    if (allowDel && !Object.keys(next).length) {
      return { kind: 'delete', nextRecord, outcome: 'synced' }
    }
    if (cur && JSON.stringify(next) === JSON.stringify(cur)) {
      return { kind: 'noop', nextRecord, outcome: 'unchanged' }
    }
    const nextText = `${JSON.stringify(next, null, 2)}\n`
    return { kind: 'replace', nextText, nextRecord, outcome: 'synced' }
  }
  if (!cur) {
    const skip = !per || (local && !Object.keys(defs).length)
    return skip ? { kind: 'noop', nextRecord, outcome: 'unchanged' } : finish({}, { ...defs })
  }
  if (local && perRaw && curRaw?.equals(perRaw)) {
    return finish(cur, { ...defs }, true)
  }
  let base = cur
  if (!local) {
    const out = new Map(
      Object.entries(cur).filter(([k, v]) => !(priv.isPrivateSetting(k) && eqOwn(pObj, k, v)))
    )
    const [cEnv, pEnv] = [ownRec(cur, 'env'), ownRec(pObj, 'env')]
    if (cEnv && pEnv) {
      const entries = Object.entries(cEnv)
      const privKeys = new Set(Object.keys(priv.privateClaudeEnv(cEnv)))
      const kept = entries.filter(([k, v]) => !(privKeys.has(k) && eqOwn(pEnv, k, v)))
      void (kept.length || !entries.length
        ? out.set('env', Object.fromEntries(kept))
        : out.delete('env'))
    }
    const [cMcp, dMcp] = [ownRec(cur, 'mcpServers'), ownRec(defs, 'mcpServers')]
    if (cMcp && pMcp && dMcp) {
      const fix = ([n, v]: [string, unknown]): [string, unknown] => [
        n,
        Object.hasOwn(dMcp, n) && eqOwn(pMcp, n, v) ? dMcp[n] : v
      ]
      out.set('mcpServers', Object.fromEntries(new Map(Object.entries(cMcp).map(fix))))
    }
    base = Object.fromEntries(out)
  }
  if (!sync) {
    return finish(base, { ...base })
  }
  const merged = ps.mergeSettings(
    defs,
    digs,
    { kind: 'present', value: base },
    { kind: 'present', value: sync },
    leg
  )
  const cMcp = ownRec(cur, 'mcpServers')
  if (cMcp && pMcp) {
    const div = Object.entries(cMcp).filter(
      ([n, v]) => Object.hasOwn(pMcp, n) && !isDeepStrictEqual(v, pMcp[n])
    )
    if (div.length) {
      const combined = new Map(Object.entries(ownRec(merged, 'mcpServers') ?? {}))
      div.forEach(([n, v]) => combined.set(n, v))
      merged.mcpServers = Object.fromEntries(combined)
    }
  }
  return finish(base, merged)
}
