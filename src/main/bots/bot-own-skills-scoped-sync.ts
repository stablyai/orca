// Scoped copy-mode sync for `.agents/skills` when a watcher reports specific changed skill folders.
import { lstat } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { BOT_AGENT_SKILLS_FOLDERS } from '../../shared/bots/bot-package'
import { isDefinitiveAbsence } from '../../shared/errors/definitive-filesystem-absence'
import { realFolderUnderRoot } from '../filesystem/real-folder-under-root'
import { pruneOrphanedSkillCopies, syncManagedAgentSkillsFolder } from './bot-own-skill-copies'
import { resolveSkillFolder, type OwnSkillsDir } from './bot-own-skill-source'
import { createSkillLink } from './bot-own-skills-dir-link'
import {
  isBotHomeOwnSkillsSyncSuspended,
  normalizeBotHomeSuspendKey,
  registerBotOwnSkillsSuspendListener
} from './bot-own-skills-suspend'
import { writeManagedSkillCopies, type ManagedSkillCopyMap } from './bot-skill-copy-manifest'
import { readAdmittedOwnSkillFast } from './bot-skill-copy-stat-cache'
import { normalizeSkillEntryKey } from './bot-skill-copy-tree'
import type { ScannedSkill } from './bot-skill-projects'

export type CoalescedLinkRequest = {
  copy: boolean
  agentsFolderOnly: boolean
  createMissingSkillsDir: boolean
  changedEntries: Set<string> | undefined
  onIncomplete: (() => void)[]
}

type ActiveLinkState = {
  homeKeys: Set<string>
  running: Promise<void>
  pending: (CoalescedLinkRequest & { promise: Promise<void> }) | null
}

const activeLinks = new Map<string, ActiveLinkState>()

registerBotOwnSkillsSuspendListener((_botId, homeKeys) => {
  const drains: Promise<void>[] = []
  for (const state of activeLinks.values()) {
    if (homeKeys.some((key) => state.homeKeys.has(key))) {
      drains.push(state.running.catch(() => {}))
      if (state.pending) {
        drains.push(state.pending.promise.catch(() => {}))
      }
    }
  }
  return drains.length > 0 ? Promise.all(drains).then(() => undefined) : undefined
})

/** Serializes per bot home without reusing a run whose source snapshot already started; callers
 *  arriving mid-run share one queued follow-up pass that snapshots fresh after the active run. */
export function coalescedLink(
  key: string,
  home: string,
  realHome: string,
  platform: NodeJS.Platform,
  request: CoalescedLinkRequest,
  run: (req: CoalescedLinkRequest) => Promise<void>
): Promise<void> {
  const runIfNotSuspended = (req: CoalescedLinkRequest): Promise<void> =>
    isBotHomeOwnSkillsSyncSuspended(home, platform) ||
    isBotHomeOwnSkillsSyncSuspended(realHome, platform)
      ? Promise.resolve()
      : run(req)
  const requestedKey = normalizeBotHomeSuspendKey(home, platform)
  const existing = activeLinks.get(key)
  if (!existing) {
    const state: ActiveLinkState = {
      homeKeys: new Set([requestedKey, normalizeBotHomeSuspendKey(realHome, platform)]),
      running: Promise.resolve(),
      pending: null
    }
    const promise = runIfNotSuspended(request).finally(() => {
      if (activeLinks.get(key) === state && state.running === promise && !state.pending) {
        activeLinks.delete(key)
      }
    })
    state.running = promise
    activeLinks.set(key, state)
    return promise
  }
  existing.homeKeys.add(requestedKey)
  if (existing.pending) {
    existing.pending.copy ||= request.copy
    existing.pending.agentsFolderOnly &&= request.agentsFolderOnly
    existing.pending.createMissingSkillsDir ||= request.createMissingSkillsDir
    if (!existing.pending.changedEntries || !request.changedEntries) {
      existing.pending.changedEntries = undefined
    } else {
      for (const entry of request.changedEntries) {
        existing.pending.changedEntries.add(entry)
      }
    }
    existing.pending.onIncomplete.push(...request.onIncomplete)
    return existing.pending.promise
  }
  const pending = { ...request, promise: Promise.resolve() }
  const promise = existing.running
    .catch(() => {})
    .then(() => {
      existing.running = promise
      existing.pending = null
      return runIfNotSuspended(pending)
    })
    .finally(() => {
      if (activeLinks.get(key) === existing && existing.running === promise && !existing.pending) {
        activeLinks.delete(key)
      }
    })
  pending.promise = promise
  existing.pending = pending
  return promise
}

type OwnSkillEntry = ScannedSkill & { entry: string }

function isValidChangedEntryName(name: string): boolean {
  return (
    name.length > 0 &&
    !name.startsWith('.') &&
    name !== '..' &&
    !name.includes('/') &&
    !name.includes('\\') &&
    !name.includes('\0')
  )
}

async function readScopedOwnSkillEntries(
  skillsFolder: string,
  entries: ReadonlySet<string>,
  platform: NodeJS.Platform,
  onIncomplete: () => void
): Promise<{ skills: OwnSkillEntry[]; scopedKeys: Set<string>; activeKeys: Set<string> }> {
  const uniqueByKey = new Map<string, string>()
  for (const name of entries) {
    if (!isValidChangedEntryName(name)) {
      continue
    }
    const key = normalizeSkillEntryKey(name, platform)
    if (!uniqueByKey.has(key)) {
      uniqueByKey.set(key, name)
    }
  }
  const names = [...uniqueByKey.values()]
  const skills: OwnSkillEntry[] = []
  for (let i = 0; i < names.length; i += 8) {
    const batch = await Promise.all(
      names.slice(i, i + 8).map(async (name) => {
        const path = join(skillsFolder, name)
        let stat: Awaited<ReturnType<typeof lstat>>
        try {
          stat = await lstat(path)
        } catch (error) {
          if (!isDefinitiveAbsence(error)) {
            onIncomplete()
          }
          return []
        }
        const linked = stat.isSymbolicLink()
        const folder = linked ? await resolveSkillFolder(path, onIncomplete) : path
        if (!folder) {
          return []
        }
        const skillFile = join(folder, 'SKILL.md')
        const fileStat = await lstat(skillFile).catch((error: unknown) =>
          isDefinitiveAbsence(error) ? null : ('unreadable' as const)
        )
        if (fileStat === 'unreadable') {
          onIncomplete()
          return []
        }
        if (!fileStat?.isFile()) {
          return []
        }
        const skill = await readAdmittedOwnSkillFast(skillFile, folder, platform, onIncomplete)
        return skill ? [{ ...skill, entry: linked ? name : basename(skill.folder) }] : []
      })
    )
    skills.push(...batch.flat())
  }
  const activeKeys = new Set(skills.map((skill) => normalizeSkillEntryKey(skill.entry, platform)))
  return {
    skills: skills.sort((a, b) => a.name.localeCompare(b.name)),
    scopedKeys: new Set(uniqueByKey.keys()),
    activeKeys
  }
}

/** Attempts a targeted copy sync for only `changedEntries`. Returns `true` if handled, or `false`
 *  when preconditions (a `skills/` folder, real `.agents/skills`, no pending recovery) require a full pass. */
export async function trySyncScopedOwnSkillCopies(args: {
  home: string
  realHome: string
  skillsDir: OwnSkillsDir
  recorded: ManagedSkillCopyMap | null
  changedEntries: ReadonlySet<string>
  platform: NodeJS.Platform
  onIncomplete: readonly (() => void)[]
}): Promise<boolean> {
  const { home, realHome, skillsDir, recorded, changedEntries, platform, onIncomplete } = args
  if (changedEntries.size === 0) {
    return true
  }
  const notifyIncomplete = () => {
    onIncomplete.forEach((cb) => cb())
  }
  const folder = BOT_AGENT_SKILLS_FOLDERS.agents
  if (recorded === null) {
    console.warn('[bots] skill copy manifest unreadable; skipping sync', folder)
    notifyIncomplete()
    return true
  }
  if (skillsDir.state !== 'found') {
    return false
  }
  for (const entry of recorded.values()) {
    if (
      entry.pendingBackup !== undefined ||
      entry.cleanupBackups?.some((backup) => backup.status === 'retiring')
    ) {
      return false
    }
  }
  if ((await realFolderUnderRoot(home, realHome, folder.split('/'))) !== 'real') {
    return false
  }
  const targetDir = join(realHome, ...folder.split('/'))
  const { skills, scopedKeys, activeKeys } = await readScopedOwnSkillEntries(
    skillsDir.folder,
    changedEntries,
    platform,
    notifyIncomplete
  )
  if (scopedKeys.size === 0) {
    return true
  }
  const manifestDirty =
    recorded.size > 0 &&
    (await pruneOrphanedSkillCopies({
      home,
      realHome,
      agentSkillsDir: targetDir,
      recorded,
      activeKeys,
      onlyKeys: scopedKeys,
      platform,
      onIncomplete: notifyIncomplete
    }))
  if (skills.length > 0) {
    await syncManagedAgentSkillsFolder({
      home,
      realHome,
      folder,
      targetDir,
      skills,
      recorded,
      manifestDirty,
      copyAgentsFolder: true,
      platform,
      onIncomplete: notifyIncomplete,
      createLink: (source, target, entry) =>
        createSkillLink(source, target, folder, entry, platform).then(() => {})
    })
  } else if (manifestDirty) {
    await writeManagedSkillCopies(home, realHome, recorded).catch((error: unknown) => {
      console.warn('[bots] skill copy manifest could not be updated after prune', error)
      notifyIncomplete()
    })
  }
  return true
}
