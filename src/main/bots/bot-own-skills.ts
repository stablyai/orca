// A bot's own skills: one folder in its home, skills/<name>/SKILL.md, with a link to each in every
// agent's skills folder so whichever agent the bot runs on loads them. For Antigravity on Windows,
// where `agy` skips junctions/symlinks, `.agents/skills/<name>` is materialized as a tracked copy
// instead and kept in sync without touching user-owned folders. Skills an agent's folder holds
// itself (older bots) stay where they are and load for that agent only.
import { lstat, mkdir, readdir, realpath, symlink } from 'node:fs/promises'
import { join } from 'node:path'
import {
  BOT_AGENT_SKILLS_FOLDERS,
  BOT_OWN_SKILLS_FOLDER,
  type BotAgentSkillsFolder
} from '../../shared/bots/bot-package'
import type { BotOwnSkillsView } from '../../shared/bots/bot-skill-projects'
import { realFolderUnderRoot } from '../filesystem/real-folder-under-root'
import { pruneOrphanedSkillCopies, syncManagedSkillCopy } from './bot-own-skill-copies'
import {
  normalizeManagedAgentSkills,
  readManagedSkillCopies,
  writeManagedSkillCopies,
  type ManagedSkillCopyEntry
} from './bot-skill-copy-manifest'
import { normalizeSkillEntryKey } from './bot-skill-copy-tree'
import { admittedSkill, type ScannedSkill, scanSkillsFolder } from './bot-skill-projects'

export type LinkBotOwnSkillsOptions = {
  agent?: string
  platform?: NodeJS.Platform
}

const activeLinks = new Map<string, { copy: boolean; promise: Promise<void> }>()

/** Serializes per bot home and coalesces equivalent in-flight runs so overlapping launches never
 *  re-hash unchanged skill trees. */
function coalescedLink(key: string, copy: boolean, run: () => Promise<void>): Promise<void> {
  const existing = activeLinks.get(key)
  if (existing && existing.copy === copy) {
    return existing.promise
  }
  const previous = existing?.promise ?? Promise.resolve()
  const promise = previous
    .catch(() => {})
    .then(run)
    .finally(() => {
      if (activeLinks.get(key)?.promise === promise) {
        activeLinks.delete(key)
      }
    })
  activeLinks.set(key, { copy, promise })
  return promise
}

async function createSkillLink(
  source: string,
  target: string,
  folder: string,
  entry: string,
  platform: NodeJS.Platform
): Promise<void> {
  await symlink(source, target, platform === 'win32' ? 'junction' : 'dir').catch(
    (error: NodeJS.ErrnoException) => {
      // Taken, or not creatable: left alone either way.
      if (error.code !== 'EEXIST') {
        console.warn('[bots] a skill link could not be made', folder, entry, error.code)
      }
    }
  )
}

export type BotOwnSkills = {
  skillsDir: string
  /** By folder name under skills/. */
  skills: (ScannedSkill & { entry: string })[]
  /** Every skill each agent's folder reaches, one entry per folder it was found in: a skill both
   *  folders reach is listed under each. */
  agentFound: (ScannedSkill & { found: BotAgentSkillsFolder })[]
}

const AGENT_FOLDERS: readonly (readonly [BotAgentSkillsFolder, string])[] = [
  ['claude', BOT_AGENT_SKILLS_FOLDERS.claude],
  ['agents', BOT_AGENT_SKILLS_FOLDERS.agents]
]

/** skills/'s own skills: real folders right under it (never links) holding a SKILL.md. */
async function ownSkillEntries(home: string, realHome: string): Promise<BotOwnSkills['skills']> {
  if ((await realFolderUnderRoot(home, realHome, [BOT_OWN_SKILLS_FOLDER])) !== 'real') {
    return []
  }
  const skillsDir = join(realHome, BOT_OWN_SKILLS_FOLDER)
  const entries = await readdir(skillsDir, { withFileTypes: true })
  const skills = await Promise.all(
    entries
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
      .map(async (entry) => {
        const skill = await admittedSkill(join(skillsDir, entry.name, 'SKILL.md'))
        return skill ? [{ ...skill, entry: entry.name }] : []
      })
  )
  return skills.flat().sort((a, b) => a.name.localeCompare(b.name))
}

/** The bot's skills as Settings and Share both read them: skills/, then every skill each agent's
 *  folder reaches (its links or managed copies into skills/ included), one entry per folder. */
export async function readBotOwnSkills(
  home: string,
  signal?: AbortSignal,
  platform: NodeJS.Platform = process.platform
): Promise<BotOwnSkills> {
  const realHome = await realpath(home)
  const skills = await ownSkillEntries(home, realHome)
  const agentFound: BotOwnSkills['agentFound'] = []
  for (const [found, folder] of AGENT_FOLDERS) {
    const scanned = await scanSkillsFolder(join(home, folder), signal)
    const normalized =
      found === 'agents'
        ? await normalizeManagedAgentSkills({
            home,
            realHome,
            ownSkills: skills,
            scanned,
            platform,
            signal
          })
        : scanned
    for (const skill of normalized) {
      agentFound.push({ ...skill, found })
    }
  }
  return { skillsDir: join(home, BOT_OWN_SKILLS_FOLDER), skills, agentFound }
}

/** Settings' view: one row per real skill folder, with the agent folders that actually reach it (none
 *  when something else holds both of a skills/ skill's names). */
export async function botOwnSkillsView(
  home: string,
  platform: NodeJS.Platform = process.platform
): Promise<BotOwnSkillsView> {
  const own = await readBotOwnSkills(home, undefined, platform)
  const loadedBy = (folder: string): BotAgentSkillsFolder[] => [
    ...new Set(
      own.agentFound.filter((skill) => skill.folder === folder).map((skill) => skill.found)
    )
  ]
  const ownFolders = new Set(own.skills.map((skill) => skill.folder))
  const agentOnly = new Map<string, BotOwnSkillsView['agentOnly'][number]>()
  for (const skill of own.agentFound) {
    if (!ownFolders.has(skill.folder) && !agentOnly.has(skill.folder)) {
      agentOnly.set(skill.folder, {
        name: skill.name,
        description: skill.description,
        folder: skill.folder,
        loadedBy: loadedBy(skill.folder)
      })
    }
  }
  const first = [...agentOnly.values()][0]?.loadedBy[0]
  const opens =
    own.skills.length === 0 && first && !(await lstat(own.skillsDir).catch(() => null))
      ? join(home, BOT_AGENT_SKILLS_FOLDERS[first])
      : own.skillsDir
  return {
    skillsDir: opens,
    skills: own.skills.map(({ name, description, folder }) => ({
      name,
      description,
      folder,
      loadedBy: loadedBy(folder)
    })),
    agentOnly: [...agentOnly.values()]
  }
}

/** Creates each missing link from the agents' folders to skills/. For Antigravity on Windows,
 *  materializes tracked real copies in `.agents/skills` (and keeps tracked copies synced/pruned)
 *  while leaving any user-owned file, folder, or link untouched. */
export async function linkBotOwnSkills(
  home: string,
  options: LinkBotOwnSkillsOptions = {}
): Promise<void> {
  const platform = options.platform ?? process.platform
  const copyAgentsFolder = platform === 'win32' && options.agent === 'antigravity'
  const realHome = await realpath(home)
  const lockKey = platform === 'win32' ? realHome.toLowerCase() : realHome
  return coalescedLink(lockKey, copyAgentsFolder, async () => {
    const skills = await ownSkillEntries(home, realHome)
    const manifest = await readManagedSkillCopies(home, realHome)
    const recorded = manifest.status === 'ok' ? manifest.entries : null
    if (skills.length === 0 && (recorded === null || recorded.size === 0)) {
      return
    }
    const persistEntry = async (
      previousName: string | undefined,
      entryName: string,
      next: ManagedSkillCopyEntry | null
    ): Promise<void> => {
      if (!recorded) {
        throw new Error('bot-skill-copies-manifest-unavailable')
      }
      const updated = new Map(recorded)
      if (previousName && previousName !== entryName) {
        updated.delete(previousName)
      }
      if (next === null) {
        updated.delete(entryName)
      } else {
        updated.set(entryName, next)
      }
      await writeManagedSkillCopies(home, realHome, updated)
      recorded.clear()
      for (const [key, value] of updated) {
        recorded.set(key, value)
      }
    }
    const activeKeys = new Set(skills.map((skill) => normalizeSkillEntryKey(skill.entry, platform)))
    for (const [found, folder] of AGENT_FOLDERS) {
      const segments = folder.split('/')
      const targetDir = join(realHome, ...segments)
      if (found === 'agents' && recorded && recorded.size > 0) {
        const pruned = await pruneOrphanedSkillCopies({
          home,
          realHome,
          agentSkillsDir: targetDir,
          recorded,
          activeKeys,
          platform
        })
        if (pruned) {
          await writeManagedSkillCopies(home, realHome, recorded).catch((error: unknown) => {
            console.warn('[bots] skill copy manifest could not be updated after prune', error)
          })
        }
      }
      if (skills.length === 0) {
        continue
      }
      const state = await realFolderUnderRoot(home, realHome, segments)
      if (state === 'other') {
        continue
      }
      if (state === 'missing') {
        await mkdir(targetDir, { recursive: true })
      }
      const recordedByKey =
        found === 'agents' && recorded
          ? new Map(
              [...recorded.entries()].map(([name, record]) => [
                normalizeSkillEntryKey(name, platform),
                { name, record }
              ])
            )
          : null
      for (const skill of skills) {
        const source = join(realHome, BOT_OWN_SKILLS_FOLDER, skill.entry)
        const target = join(targetDir, skill.entry)
        const existingRecord = recordedByKey?.get(normalizeSkillEntryKey(skill.entry, platform))
        if (found === 'agents' && (copyAgentsFolder || existingRecord !== undefined)) {
          if (!recorded) {
            console.warn(
              '[bots] skill copy manifest unreadable; skipping sync',
              folder,
              skill.entry
            )
            continue
          }
          try {
            const outcome = await syncManagedSkillCopy({
              home,
              realHome,
              source,
              agentSkillsDir: targetDir,
              entry: skill.entry,
              recorded: existingRecord?.record,
              createIfMissing: copyAgentsFolder,
              platform,
              persistManifest: (next) => persistEntry(existingRecord?.name, skill.entry, next)
            })
            if (outcome.status === 'unchanged' && existingRecord?.name !== skill.entry) {
              await persistEntry(existingRecord?.name, skill.entry, existingRecord?.record ?? null)
            } else if (outcome.status === 'user-owned' || outcome.status === 'missing') {
              if (existingRecord) {
                await persistEntry(existingRecord.name, skill.entry, null)
              }
              if (outcome.status === 'missing') {
                await createSkillLink(source, target, folder, skill.entry, platform)
              }
            }
          } catch (error) {
            console.warn('[bots] a skill copy could not be synced', folder, skill.entry, error)
          }
          continue
        }
        await createSkillLink(source, target, folder, skill.entry, platform)
      }
    }
  })
}
