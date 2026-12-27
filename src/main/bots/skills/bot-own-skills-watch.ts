// Per-bot recursive fs.watch attach and O(1) root identity probing for Windows Antigravity skills.
import { watch } from 'node:fs'
import { lstat, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { BOT_OWN_SKILLS_FOLDER } from '../../../shared/bots/sharing/bot-package'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import { watchedDirectoryDeletionCheck } from '../../../shared/file-watch/windows-deleted-directory-watch'
import { realFolderUnderRoot } from '../../filesystem/real-folder-under-root'
import { isBotOwnSkillsSyncSuspended } from './bot-own-skills-suspend'
import {
  closeNativeSkillsWatcher,
  markSkillsWatchDirtyAll,
  markSkillsWatchDirtyEntry,
  topLevelSkillEntry,
  type BotSkillsWatch,
  type SkillsDirIdentity
} from './bot-own-skills-watch-store'

export type BotSkillsWatchAttachHooks = {
  isCurrent: (entry: BotSkillsWatch, gen: number) => boolean
  botExists: (botId: string) => boolean
  removeWatch: (botId: string) => void
  touchWatch: (entry: BotSkillsWatch) => void
  scheduleSync: (entry: BotSkillsWatch, delayMs?: number) => void
  enqueueSync: (entry: BotSkillsWatch) => void
}

async function readRealDirIdentity(dir: string): Promise<SkillsDirIdentity | null> {
  const stat = await lstat(dir, { bigint: true }).catch(() => null)
  return stat?.isDirectory() && !stat.isSymbolicLink() ? { dev: stat.dev, ino: stat.ino } : null
}

function sameIdentity(a: SkillsDirIdentity | null, b: SkillsDirIdentity | null): boolean {
  return a !== null && b !== null && a.dev === b.dev && a.ino === b.ino
}

export function probeWatchedSkillsDir(
  entry: BotSkillsWatch,
  hooks: BotSkillsWatchAttachHooks
): void {
  if (entry.probeInFlight) {
    return
  }
  entry.probeInFlight = true
  const gen = entry.generation
  const target = entry.skillsDir ?? join(entry.home, BOT_OWN_SKILLS_FOLDER)
  void readRealDirIdentity(target)
    .then((live) => {
      entry.probeInFlight = false
      if (!hooks.isCurrent(entry, gen) || isBotOwnSkillsSyncSuspended(entry.botId)) {
        return
      }
      if (entry.mode === 'missing-skills-dir') {
        if (live) {
          void attachBotSkillsWatcher(entry, true, hooks)
        }
        return
      }
      if (entry.mode !== 'watching') {
        return
      }
      if (!live) {
        closeNativeSkillsWatcher(entry)
        entry.skillsDirIdentity = null
        entry.mode = 'missing-skills-dir'
        markSkillsWatchDirtyAll(entry)
        hooks.enqueueSync(entry)
      } else if (!sameIdentity(entry.skillsDirIdentity, live)) {
        closeNativeSkillsWatcher(entry)
        entry.skillsDirIdentity = null
        void attachBotSkillsWatcher(entry, true, hooks)
      }
    })
    .catch(() => {
      entry.probeInFlight = false
    })
}

// 20 ms exceeds Windows' 15.625 ms NTFS clock tick so a post-attach write is never treated as pre-attach.
export const WINDOWS_ACCESS_TICK_MARGIN_NS = 20_000_000n
// FAT/exFAT leaves ChangeTime=0 (1601-01-01); libuv's 32-bit FILETIME-to-Unix wrap yields 1240428288s.
const WINDOWS_ZERO_CTIME_WRAP_NS = 1_240_428_288_000_000_000n

// oxlint-disable-next-line unicorn/prefer-date-now -- real OS wall clock matching NTFS timestamps even when Date.now is spied on
const wallClockNs = (): bigint => BigInt(new Date().getTime()) * 1_000_000n

export function isWindowsAccessOnlyStat(
  entry: Pick<BotSkillsWatch, 'seenFileSigs' | 'attachedAtNs'>,
  relPath: string,
  stat: {
    isFile(): boolean
    isDirectory(): boolean
    dev: bigint
    ino: bigint
    size: bigint
    mtimeNs: bigint
    ctimeNs: bigint
    atimeNs: bigint
  },
  nowNs = wallClockNs()
): boolean {
  if (!stat.isFile() && !stat.isDirectory()) {
    return false
  }
  const key = relPath.replaceAll('\\', '/').toLowerCase()
  const sig = `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`
  const prior = entry.seenFileSigs.get(key)
  entry.seenFileSigs.set(key, { sig, atimeNs: stat.atimeNs, seenAtNs: nowNs })
  if (prior !== undefined && prior.sig !== sig) {
    return false
  }
  const hasRealCtime = stat.ctimeNs > 0n && stat.ctimeNs !== WINDOWS_ZERO_CTIME_WRAP_NS
  // Windows ReadDirectoryChangesW emits 'change' for FILE_NOTIFY_CHANGE_LAST_ACCESS reads and
  // delayed NTFS directory-entry flushes (where atime === ctime). On first sight, drop only
  // events whose real ctime predates watcher attach (when the wall clock has not stepped back);
  // on repeat sightings, compare against prior.seenAtNs so a late-arriving same-tick rewrite is kept.
  const preAttachEvent =
    hasRealCtime &&
    nowNs >= entry.attachedAtNs &&
    entry.attachedAtNs > WINDOWS_ACCESS_TICK_MARGIN_NS &&
    stat.ctimeNs < entry.attachedAtNs - WINDOWS_ACCESS_TICK_MARGIN_NS
  const priorInsideTick =
    prior !== undefined &&
    hasRealCtime &&
    prior.seenAtNs >= stat.ctimeNs - WINDOWS_ACCESS_TICK_MARGIN_NS &&
    prior.seenAtNs <= stat.ctimeNs + WINDOWS_ACCESS_TICK_MARGIN_NS
  const unchangedPastTick =
    prior !== undefined &&
    !priorInsideTick &&
    (stat.atimeNs > prior.atimeNs ||
      (hasRealCtime &&
        nowNs >= prior.seenAtNs &&
        prior.seenAtNs > WINDOWS_ACCESS_TICK_MARGIN_NS &&
        stat.ctimeNs < prior.seenAtNs - WINDOWS_ACCESS_TICK_MARGIN_NS))
  return preAttachEvent || unchangedPastTick
}

async function isWindowsAccessOnlyChange(
  entry: BotSkillsWatch,
  skillsDir: string,
  relPath: string
): Promise<boolean> {
  const stat = await lstat(join(skillsDir, relPath), { bigint: true }).catch(() => null)
  return stat !== null && isWindowsAccessOnlyStat(entry, relPath, stat)
}

export function attachBotSkillsWatcher(
  entry: BotSkillsWatch,
  markDirtyOnAttach: boolean,
  hooks: BotSkillsWatchAttachHooks
): Promise<void> {
  if (isBotOwnSkillsSyncSuspended(entry.botId)) {
    return Promise.resolve()
  }
  if (entry.attachInFlight) {
    if (markDirtyOnAttach) {
      markSkillsWatchDirtyAll(entry)
    }
    return entry.attachInFlight
  }
  const gen = entry.generation
  const work = (async () => {
    try {
      const realHome = await realpath(entry.home).catch(() => null)
      if (!hooks.isCurrent(entry, gen) || isBotOwnSkillsSyncSuspended(entry.botId)) {
        return
      }
      if (!realHome || !hooks.botExists(entry.botId)) {
        hooks.removeWatch(entry.botId)
        return
      }
      const skillsState = await realFolderUnderRoot(entry.home, realHome, [BOT_OWN_SKILLS_FOLDER])
      if (!hooks.isCurrent(entry, gen) || isBotOwnSkillsSyncSuspended(entry.botId)) {
        return
      }
      const skillsDir = join(realHome, BOT_OWN_SKILLS_FOLDER)
      entry.skillsDir = skillsDir
      const setNonWatching = (mode: 'missing-skills-dir' | 'fallback') => {
        closeNativeSkillsWatcher(entry)
        entry.skillsDirIdentity = null
        entry.mode = mode
        if (markDirtyOnAttach) {
          markSkillsWatchDirtyAll(entry)
          hooks.enqueueSync(entry)
        }
      }
      if (skillsState === 'missing') {
        setNonWatching('missing-skills-dir')
        return
      }
      if (skillsState !== 'real') {
        setNonWatching('fallback')
        return
      }
      const identity = await readRealDirIdentity(skillsDir)
      if (!hooks.isCurrent(entry, gen) || isBotOwnSkillsSyncSuspended(entry.botId)) {
        return
      }
      if (!identity) {
        setNonWatching('missing-skills-dir')
        return
      }
      closeNativeSkillsWatcher(entry)
      entry.seenFileSigs.clear()
      entry.attachedAtNs = wallClockNs()
      const isRootDeleted = watchedDirectoryDeletionCheck(skillsDir, process.platform)
      const nativeWatcher = watch(
        skillsDir,
        { recursive: true, persistent: false },
        (eventType, filename) => {
          if (
            !hooks.isCurrent(entry, gen) ||
            entry.watcher !== nativeWatcher ||
            isBotOwnSkillsSyncSuspended(entry.botId)
          ) {
            return
          }
          hooks.touchWatch(entry)
          if (isRootDeleted(eventType, filename)) {
            closeNativeSkillsWatcher(entry)
            entry.skillsDirIdentity = null
            entry.mode = 'missing-skills-dir'
            markSkillsWatchDirtyAll(entry)
            hooks.scheduleSync(entry, 0)
            return
          }
          const target = topLevelSkillEntry(filename)
          if (target.kind === 'ignore') {
            return
          }
          if (target.kind === 'full') {
            markSkillsWatchDirtyAll(entry)
            if (eventType === 'rename') {
              probeWatchedSkillsDir(entry, hooks)
            }
            hooks.scheduleSync(entry)
            return
          }
          const relName = typeof filename === 'string' ? filename : null
          // Windows may report deletions/renames using an 8.3 short alias (e.g. MYLONG~1).
          if (process.platform === 'win32' && eventType === 'rename' && target.name.includes('~')) {
            markSkillsWatchDirtyAll(entry)
            hooks.scheduleSync(entry)
            return
          }
          if (
            process.platform === 'win32' &&
            eventType === 'change' &&
            relName &&
            !skillsDir.startsWith('\\\\')
          ) {
            void isWindowsAccessOnlyChange(entry, skillsDir, relName).then((accessOnly) => {
              if (
                accessOnly ||
                !hooks.isCurrent(entry, gen) ||
                entry.watcher !== nativeWatcher ||
                isBotOwnSkillsSyncSuspended(entry.botId)
              ) {
                return
              }
              markSkillsWatchDirtyEntry(entry, target.name)
              hooks.scheduleSync(entry)
            })
            return
          }
          markSkillsWatchDirtyEntry(entry, target.name)
          hooks.scheduleSync(entry)
        }
      )
      nativeWatcher.unref?.()
      nativeWatcher.on('error', () => {
        if (entry.watcher !== nativeWatcher) {
          return
        }
        closeNativeSkillsWatcher(entry)
        entry.skillsDirIdentity = null
        entry.mode = 'fallback'
        markSkillsWatchDirtyAll(entry)
        hooks.scheduleSync(entry)
      })
      nativeWatcher.on('close', () => {
        if (entry.watcher !== nativeWatcher) {
          return
        }
        entry.watcher = null
        entry.skillsDirIdentity = null
        entry.mode = 'missing-skills-dir'
        markSkillsWatchDirtyAll(entry)
        hooks.scheduleSync(entry)
      })
      entry.watcher = nativeWatcher
      entry.skillsDirIdentity = identity
      entry.mode = 'watching'
      if (markDirtyOnAttach || entry.dirtyAll || entry.dirtyEntries.size > 0) {
        if (markDirtyOnAttach) {
          markSkillsWatchDirtyAll(entry)
        }
        hooks.enqueueSync(entry)
      }
    } catch (error) {
      if (!hooks.isCurrent(entry, gen)) {
        return
      }
      closeNativeSkillsWatcher(entry)
      entry.skillsDirIdentity = null
      entry.mode = isDefinitiveAbsence(error) ? 'missing-skills-dir' : 'fallback'
      markSkillsWatchDirtyAll(entry)
      hooks.enqueueSync(entry)
    }
  })().finally(() => {
    if (entry.attachInFlight === work) {
      entry.attachInFlight = null
    }
  })
  entry.attachInFlight = work
  return work
}
