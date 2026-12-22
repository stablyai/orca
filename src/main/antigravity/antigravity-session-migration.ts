// Recoverable lazy migration of an Antigravity conversation (.db + WAL/SHM + brain/subagents/swarm)
// into a per-chat slot, guarding against concurrent writes and cancelled launches.

import * as destination from './profiles/antigravity-history-destination'
import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import * as fs from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { copyPath } from '../../shared/copy-path'
import {
  antigravitySwarmMembersPath,
  isSafeAntigravityConversationId
} from './antigravity-brain-paths'
import { readSwarmMembersFile } from './antigravity-swarm-members'

export const { removeStagedMigrationFiles } = destination
const { DB_SFX } = destination
const BUSY_ERR = 'Antigravity conversation is changing in another process; try again in a moment.'
const hasCode = (e: unknown, ...c: readonly string[]) =>
  typeof e === 'object' && e !== null && 'code' in e && c.includes(String(e.code))
const statSafe = <T>(p: Promise<T>): Promise<T | null> =>
  p.catch((e: unknown) => (hasCode(e, 'ENOENT', 'ENOTDIR') ? null : Promise.reject(e)))

const snapDb = async (dir: string, id: string) =>
  (
    await Promise.all(
      DB_SFX.map(async (s) => {
        const st = await statSafe(
          fs.lstat(join(dir, 'conversations', `${id}.db${s}`), { bigint: true })
        )
        return st?.isFile() ? `${s}:${st.size}:${st.mtimeNs}:${st.ino}` : `${s}:-`
      })
    )
  ).join('|')

async function snapTree(dir: string, assertCurrent?: () => void): Promise<string | null> {
  if (!(await statSafe(fs.lstat(dir)))?.isDirectory()) {
    return null
  }
  const lines: string[] = []
  const walk = async (cur: string, rel: string): Promise<void> => {
    assertCurrent?.()
    const entries = (await fs.readdir(cur, { withFileTypes: true }).catch(() => [])).sort((a, b) =>
      a.name.localeCompare(b.name)
    )
    for (const e of entries) {
      assertCurrent?.()
      const full = join(cur, e.name)
      const nextRel = rel ? `${rel}/${e.name}` : e.name
      const st = await statSafe(fs.lstat(full, { bigint: true }))
      if (!st || st.isSymbolicLink()) {
        continue
      }
      if (st.isDirectory()) {
        lines.push(`d:${nextRel}`)
        await walk(full, nextRel)
      } else if (st.isFile()) {
        lines.push(`f:${nextRel}:${st.size}:${st.mtimeNs}:${st.ino}`)
      }
    }
  }
  await walk(dir, '')
  return lines.join('\n')
}

export async function collectChildBrainIds(brainRoot: string, convId: string): Promise<string[]> {
  const childIds = new Set<string>()
  const subs = await fs
    .readdir(join(brainRoot, convId, '.system_generated', 'subagents'), { withFileTypes: true })
    .catch(() => [])
  for (const e of subs) {
    if (e.isFile() && e.name.endsWith('.json')) {
      childIds.add(e.name.slice(0, -5))
    }
  }
  const swarm = await readSwarmMembersFile(
    antigravitySwarmMembersPath(brainRoot, convId),
    { mtimeMs: -1, size: -1 },
    true
  ).catch(() => null)
  for (const m of swarm && 'members' in swarm ? swarm.members : []) {
    childIds.add(m.id)
  }
  return [...childIds].filter((id) => id !== convId && isSafeAntigravityConversationId(id))
}

export type StagedAntigravityMigration = {
  commit: () => Promise<void>
  discard: () => Promise<void>
}

export async function stageAntigravitySessionMigration(
  srcDir: string,
  slotDir: string,
  convId: string,
  move: boolean,
  plat: NodeJS.Platform,
  assertCurrent?: () => void,
  forkChildren?: string[]
): Promise<StagedAntigravityMigration | undefined> {
  assertCurrent?.()
  if (!isSafeAntigravityConversationId(convId) || resolve(srcDir) === resolve(slotDir)) {
    return
  }
  return destination.withHistoryDestination(srcDir, slotDir, (ctx) =>
    stageFiles(ctx, srcDir, slotDir, convId, move, plat, assertCurrent, forkChildren)
  )
}

async function stageFiles(
  ctx: destination.HistoryDestCtx,
  ...args: Parameters<typeof stageAntigravitySessionMigration>
) {
  const [srcDir, slotDir, convId, move, plat, assertCurrent, forkChildren] = args
  const [convDir, brainDir, forkBrains] = [ctx.conv, ctx.brain, ctx.created]
  const destDb = join(convDir, `${convId}.db`)
  const marker = `${destDb}.migrating`
  const [hasDest, hasMarker, srcConvDir, srcBrainDir] = await Promise.all([
    destination.privateFile(destDb),
    statSafe(fs.lstat(marker)),
    statSafe(fs.lstat(join(srcDir, 'conversations'))),
    statSafe(fs.lstat(join(srcDir, 'brain')))
  ])
  if (
    (hasDest && !hasMarker) ||
    (srcConvDir && !srcConvDir.isDirectory()) ||
    (srcBrainDir && !srcBrainDir.isDirectory())
  ) {
    return undefined
  }
  const srcDb = join(srcDir, 'conversations', `${convId}.db`)
  if (!(await statSafe(fs.lstat(srcDb)))?.isFile()) {
    return undefined
  }
  const brainSnaps: { path: string; snap: string }[] = []
  const profileDest = destination.isProfileDestination(resolve(slotDir))
  const copyBrain = async (id: string) => {
    assertCurrent?.()
    const [srcBrain, destBrain] = [join(srcDir, 'brain', id), join(brainDir, id)]
    const snap = () => snapTree(srcBrain, assertCurrent)
    if (!forkChildren && id !== convId && profileDest) {
      const s = await destination.preserveBrain(srcBrain, destBrain, snap, assertCurrent)
      return s ? (brainSnaps.push({ path: srcBrain, snap: s }), true) : false
    }
    for (let attempt = 0; attempt < 3; attempt++) {
      assertCurrent?.()
      const before = await snapTree(srcBrain, assertCurrent)
      if (before === null) {
        if (attempt === 0 && (!forkChildren || id === convId)) {
          return false
        }
        throw new Error(BUSY_ERR)
      }
      await destination.prepareBrain(destBrain, Boolean(forkChildren), attempt, forkBrains)
      await copyPath(srcBrain, destBrain, {
        recursive: true,
        force: true,
        filter: async (p) => (assertCurrent?.(), !(await statSafe(fs.lstat(p)))?.isSymbolicLink())
      })
      if ((await snapTree(srcBrain, assertCurrent)) === before) {
        brainSnaps.push({ path: srcBrain, snap: before })
        return true
      }
    }
    await fs.rm(destBrain, { recursive: true, force: true }).catch(() => undefined)
    throw new Error(BUSY_ERR)
  }
  const stagedOwnBrain = await copyBrain(convId)
  if (stagedOwnBrain) {
    for (const child of forkChildren ??
      (await collectChildBrainIds(join(srcDir, 'brain'), convId))) {
      await copyBrain(child)
    }
  }
  const chmodPrivate = (p: string) => (plat === 'win32' ? Promise.resolve() : fs.chmod(p, 0o600))
  let dbResult: { snap: string; files: string[] } | null = null
  for (let attempt = 0; attempt < 3; attempt++) {
    assertCurrent?.()
    const before = await snapDb(srcDir, convId)
    const st = await statSafe(fs.lstat(srcDb))
    if (!st?.isFile()) {
      return undefined
    }
    const tag = `${process.pid}-${randomUUID()}.tmp`
    const staged: { sfx: (typeof DB_SFX)[number]; src: string; tmp: string; dst: string }[] = []
    let gone = false
    try {
      for (const sfx of DB_SFX) {
        assertCurrent?.()
        const src = `${srcDb}${sfx}`
        if (sfx !== '' && !(await statSafe(fs.lstat(src)))?.isFile()) {
          continue
        }
        const tmp = join(convDir, `${convId}.db${sfx}.${tag}`)
        try {
          await fs.copyFile(src, tmp, constants.COPYFILE_EXCL)
        } catch (e) {
          if (hasCode(e, 'ENOENT')) {
            gone = true
            break
          }
          throw e
        }
        await chmodPrivate(tmp)
        if (sfx === '') {
          await fs.utimes(tmp, st.atime, st.mtime)
        }
        staged.push({ sfx, src, tmp, dst: `${destDb}${sfx}` })
      }
      if (!gone && (await snapDb(srcDir, convId)) === before) {
        if (move) {
          const markerTmp = `${marker}.${tag}`
          await fs.writeFile(markerTmp, '', { flag: 'wx', mode: 0o600 })
          await fs.rename(markerTmp, marker).catch(async (e) => {
            await fs.rm(markerTmp, { force: true }).catch(() => undefined)
            throw e
          })
        }
        const present = new Set(staged.map((f) => f.sfx))
        for (const sfx of DB_SFX) {
          if (sfx !== '' && !present.has(sfx)) {
            await fs.rm(`${destDb}${sfx}`, { force: true })
          }
        }
        for (const f of staged) {
          if (f.sfx !== '') {
            await fs.rename(f.tmp, f.dst)
          }
        }
        const main = staged[0]
        if (main) {
          await fs.rename(main.tmp, main.dst)
        }
        dbResult = { snap: before, files: staged.map((f) => f.src) }
        forkBrains.length = 0
        break
      }
    } catch (e) {
      await Promise.all(staged.map((f) => fs.rm(f.tmp, { force: true }).catch(() => undefined)))
      throw e
    }
    await Promise.all(staged.map((f) => fs.rm(f.tmp, { force: true }).catch(() => undefined)))
  }
  if (!dbResult) {
    throw new Error(BUSY_ERR)
  }
  let done = false
  if (!move) {
    return undefined
  }
  const pending = join(slotDir, 'conversations', `${convId}.db.migrating`)
  return {
    commit: async () => {
      assertCurrent?.()
      if (done || !dbResult) {
        return
      }
      const brainsToRemove: { path: string; snap: string }[] = []
      for (const b of brainSnaps) {
        if ((await snapTree(b.path, assertCurrent)) === b.snap) {
          brainsToRemove.push(b)
        }
      }
      assertCurrent?.()
      done = true
      const committedDb = dbResult
      brainSnaps.length = 0
      dbResult = null
      // Clear marker first so an interrupted cleanup never overwrites the live slot on retry.
      await fs.rm(pending, { force: true }).catch(() => undefined)
      if ((await snapDb(srcDir, convId)) === committedDb.snap) {
        const [mainDb, ...sidecars] = committedDb.files
        let mainRemoved = false
        if (mainDb) {
          try {
            await fs.rm(mainDb, { force: true })
            mainRemoved = true
          } catch {
            mainRemoved = false
          }
        }
        if (mainRemoved) {
          await Promise.all(sidecars.map((p) => fs.rm(p, { force: true }).catch(() => undefined)))
          for (const b of brainsToRemove) {
            if ((await snapTree(b.path)) === b.snap) {
              await fs.rm(b.path, { recursive: true, force: true }).catch(() => undefined)
            }
          }
        }
      }
    },
    discard: async () => {
      assertCurrent?.()
      if (done) {
        return
      }
      const [hasMark, hasSrc] = await Promise.all([
        statSafe(fs.lstat(pending)),
        statSafe(fs.lstat(srcDb))
      ])
      assertCurrent?.()
      done = true
      brainSnaps.length = 0
      dbResult = null
      if (hasMark?.isFile() && hasSrc?.isFile()) {
        await removeStagedMigrationFiles(slotDir, convId, stagedOwnBrain ? [convId] : [])
      }
    }
  }
}
