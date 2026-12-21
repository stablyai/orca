import type { BigIntStats } from 'node:fs'
import type { ClaudeProfileDescriptor } from './claude-profile-paths'
import { ClaudeProfileSurfaceError } from './claude-profile-report'

type St = BigIntStats | null
type Prof = ClaudeProfileDescriptor
type Code = ClaudeProfileSurfaceError['code']
type Rd = { cleanupVersion: number | null; text: string } | null
type LFs = { mk: (p: string) => void; st: (p: string) => St; rmd: (p: string) => void }
type HFs = { rd: (p: string) => Rd; link: (a: string, b: string) => boolean }
type SyncFs = LFs & HFs & { rm: (p: string, t: string) => boolean; unl: (p: string) => void }
export const CLAUDE_PROFILE_CLEANUP_VERSION = 1
export const isValidCleanupVersion = (v: unknown): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= 1
export const isRec = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)
export const errCode = (e: unknown) => (isRec(e) && 'code' in e ? String(e.code) : '')
export const isDir = (s: St): s is BigIntStats => Boolean(s?.isDirectory() && !s.isSymbolicLink())
export const isFile = (s: St): s is BigIntStats => Boolean(s?.isFile() && !s.isSymbolicLink())
export const idOf = (s: BigIntStats) => `${s.dev}:${s.ino}`
export const err = (c: Code, m: string) => new ClaudeProfileSurfaceError(c, m)
export function req(ok: boolean, c: Code, m: string): asserts ok {
  if (!ok) {
    throw err(c, m)
  }
}
export function runWithMarkerLock<T>(mPath: string, ops: SyncFs, run: () => T): T {
  let ownId = ''
  const [lp, lk] = [`${mPath}.lock`, 'Claude profile marker is locked']
  for (let i = 0; ; i++) {
    try {
      ops.mk(lp)
      const owned = ops.st(lp)
      req(isDir(owned), 'locked', lk)
      ownId = idOf(owned)
      break
    } catch (e) {
      const c = errCode(e)
      if (c !== 'EEXIST' && !(process.platform === 'win32' && c === 'EPERM')) {
        throw e
      }
      const s = i === 0 ? ops.st(lp) : null
      const stale = isDir(s) && Date.now() - Number(s.mtimeNs / 1_000_000n) > 10_000
      req(i === 0 && (s === null || stale), 'locked', lk)
      try {
        void (s && ops.rmd(lp))
      } catch (re) {
        req(errCode(re) === 'ENOENT', 'locked', lk)
      }
    }
  }
  try {
    return (recoverHeldMarkerSync(mPath, ops), run())
  } finally {
    try {
      const cur = ops.st(lp)
      void (isDir(cur) && idOf(cur) === ownId && ops.rmd(lp))
    } catch {}
  }
}
function recoverHeldMarkerSync(mPath: string, ops: SyncFs): void {
  const hp = `${mPath}.held`
  for (let i = 0; i < 6; i++) {
    const [hs, ms] = [ops.st(hp), ops.st(mPath)]
    if (!hs) {
      return
    }
    req(isFile(hs), 'retained-conflict', 'Held marker is not a file')
    if (isFile(ms) && idOf(ms) === idOf(hs) && hs.nlink >= 2n) {
      return ops.unl(hp)
    }
    req(hs.nlink === 1n, 'retained-conflict', 'Held marker has extra links')
    const [held, live] = [ops.rd(hp), ops.rd(mPath)]
    if (!held || (live && (live.cleanupVersion ?? 0) >= (held.cleanupVersion ?? 0))) {
      return void (held && ops.unl(hp))
    }
    void (!live ? ops.link(hp, mPath) : ops.rm(mPath, live.text))
  }
  throw err('retained-conflict', 'Claude profile marker kept changing')
}
// Persist host-local identity in a stable key order for comparison.
const distro = (p: Prof) => (p.target.runtime === 'wsl' ? p.target.distro : undefined)
const ownJson = (v: unknown, a: unknown, r: unknown, d: unknown, cleanupVersion?: number) =>
  JSON.stringify({ version: v, accountId: a, runtime: r, distro: d, cleanupVersion })
export const formatProfileMarkerRecord = (p: Prof, cv?: number): string =>
  ownJson(p.version, p.accountId, p.target.runtime, distro(p), cv)
const cmp = (v: unknown, a: unknown, r: unknown, d: unknown) =>
  ownJson(v, a, r, r === 'wsl' && typeof d === 'string' ? d.trim().toLowerCase() : d)
export function validateProfileMarkerObject(v: unknown, p: Prof) {
  req(isRec(v), 'unreadable', 'Claude profile marker is unreadable')
  const same =
    cmp(v.version, v.accountId, v.runtime, v.distro) ===
    cmp(p.version, p.accountId, p.target.runtime, distro(p))
  req(same, 'invalid-profile', 'Claude profile belongs to another account or target')
  const cv = Object.hasOwn(v, 'cleanupVersion') ? v.cleanupVersion : undefined
  req(cv === undefined || isValidCleanupVersion(cv), 'invalid-profile', 'cleanup version invalid')
  return { cleanupVersion: cv ?? null }
}
