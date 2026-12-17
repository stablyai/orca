// Per-bot recursive fs.watch attach and O(1) root identity probing for Windows Antigravity skills.
import { watch } from 'node:fs'
import { lstat, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { BOT_OWN_SKILLS_FOLDER } from '../../shared/bots/bot-package'
import { isDefinitiveAbsence } from '../../shared/errors/definitive-filesystem-absence'
import { watchedDirectoryDeletionCheck } from '../../shared/file-watch/windows-deleted-directory-watch'
import { realFolderUnderRoot } from '../filesystem/real-folder-under-root'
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
          } else {
            markSkillsWatchDirtyEntry(entry, target.name)
          }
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
