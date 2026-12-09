// A bot's own skills: one folder in its home, skills/<name>/SKILL.md, with a link to each in every
// agent's skills folder so whichever agent the bot runs on loads them. For Antigravity on Windows,
// where `agy` skips junctions/symlinks, `.agents/skills/<name>` is materialized as a tracked copy
// instead and kept in sync without touching user-owned folders. Skills an agent's folder holds
// itself (older bots) stay where they are and load for that agent only.
import { lstat, mkdir, readdir, readlink, realpath, symlink, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import {
  BOT_AGENT_SKILLS_FOLDERS,
  BOT_OWN_SKILLS_FOLDER,
  type BotAgentSkillsFolder
} from '../../shared/bots/bot-package'
import type { BotOwnSkillsView } from '../../shared/bots/bot-skill-projects'
import { isDefinitiveAbsence } from '../../shared/errors/definitive-filesystem-absence'
import { realFolderUnderRoot } from '../filesystem/real-folder-under-root'
import {
  normalizeManagedAgentSkills,
  pruneOrphanedSkillCopies,
  recoverPendingSkillCopyBackups,
  syncManagedAgentSkillsFolder
} from './bot-own-skill-copies'
import { readManagedSkillCopies, writeManagedSkillCopies } from './bot-skill-copy-manifest'
import { normalizeSkillEntryKey, sameSkillPath } from './bot-skill-copy-tree'
import { admittedSkill, type ScannedSkill, scanSkillsFolder } from './bot-skill-projects'

export type LinkBotOwnSkillsOptions = {
  agent?: string
  platform?: NodeJS.Platform
}

type ActiveLinkState = {
  running: Promise<void>
  pending: { copy: boolean; promise: Promise<void> } | null
}

const activeLinks = new Map<string, ActiveLinkState>()

/** Serializes per bot home without reusing a run whose source snapshot already started; callers
 *  arriving mid-run share one queued follow-up pass that snapshots fresh after the active run. */
function coalescedLink(
  key: string,
  copy: boolean,
  run: (copy: boolean) => Promise<void>
): Promise<void> {
  const existing = activeLinks.get(key)
  if (!existing) {
    const state: ActiveLinkState = { running: Promise.resolve(), pending: null }
    const promise = run(copy).finally(() => {
      if (activeLinks.get(key) === state && state.running === promise && !state.pending) {
        activeLinks.delete(key)
      }
    })
    state.running = promise
    activeLinks.set(key, state)
    return promise
  }
  if (existing.pending) {
    if (copy) {
      existing.pending.copy = true
    }
    return existing.pending.promise
  }
  const pending = { copy, promise: Promise.resolve() }
  const promise = existing.running
    .catch(() => {})
    .then(() => {
      existing.running = promise
      existing.pending = null
      return run(pending.copy)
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

/** Removes the links `createSkillLink` made in `targetDir` whose skills/<entry> is gone. Only a link
 *  pointing at exactly that folder is Orca's; any other file, folder or link is left alone. */
async function pruneDanglingSkillLinks(
  realHome: string,
  targetDir: string,
  folder: string,
  activeKeys: ReadonlySet<string>,
  platform: NodeJS.Platform
): Promise<void> {
  const entries = await readdir(targetDir, { withFileTypes: true }).catch(() => [])
  for (const entry of entries) {
    if (!entry.isSymbolicLink() || activeKeys.has(normalizeSkillEntryKey(entry.name, platform))) {
      continue
    }
    const target = join(targetDir, entry.name)
    const source = join(realHome, BOT_OWN_SKILLS_FOLDER, entry.name)
    if (!sameSkillPath(await readlink(target).catch(() => null), source, platform)) {
      continue
    }
    if (await lstat(source).then(() => false, isDefinitiveAbsence)) {
      await unlink(target).catch((error: NodeJS.ErrnoException) => {
        console.warn(
          '[bots] a dangling skill link could not be removed',
          folder,
          entry.name,
          error.code
        )
      })
    }
  }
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

/** skills/'s own skill folders, resolved, for an agent that is handed them rather than reading the
 *  links: Pi loads a folder's .agents/skills only once the user trusts it, which a chat can't ask. */
export async function botOwnSkillFolders(home: string): Promise<string[]> {
  return (await ownSkillEntries(home, await realpath(home))).map((skill) => skill.folder)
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

/** Creates each missing link from the agents' folders to skills/ and removes those whose skill was
 *  deleted. For Antigravity on Windows, materializes tracked real copies in `.agents/skills` (and
 *  keeps tracked copies synced/pruned) while leaving any user-owned file, folder, or link untouched. */
export async function linkBotOwnSkills(
  home: string,
  options: LinkBotOwnSkillsOptions = {}
): Promise<void> {
  const platform = options.platform ?? process.platform
  const copyAgentsFolder = platform === 'win32' && options.agent === 'antigravity'
  const realHome = await realpath(home)
  const lockKey = `${platform}:${platform === 'win32' ? realHome.toLowerCase() : realHome}`
  return coalescedLink(lockKey, copyAgentsFolder, async (shouldCopyAgentsFolder) => {
    const skills = await ownSkillEntries(home, realHome)
    const manifest = await readManagedSkillCopies(home, realHome)
    const recorded = manifest.status === 'ok' ? manifest.entries : null
    const activeKeys = new Set(skills.map((skill) => normalizeSkillEntryKey(skill.entry, platform)))
    for (const [found, folder] of AGENT_FOLDERS) {
      const segments = folder.split('/')
      const targetDir = join(realHome, ...segments)
      let manifestDirty = false
      if (found === 'agents' && recorded && recorded.size > 0) {
        if (
          await recoverPendingSkillCopyBackups({
            home,
            realHome,
            agentSkillsDir: targetDir,
            recorded,
            platform
          })
        ) {
          manifestDirty = true
        }
        if (
          await pruneOrphanedSkillCopies({
            home,
            realHome,
            agentSkillsDir: targetDir,
            recorded,
            activeKeys,
            platform
          })
        ) {
          manifestDirty = true
        }
      }
      const state = await realFolderUnderRoot(home, realHome, segments)
      if (state === 'real') {
        await pruneDanglingSkillLinks(realHome, targetDir, folder, activeKeys, platform)
      }
      if (skills.length === 0 || state === 'other') {
        if (manifestDirty && recorded) {
          await writeManagedSkillCopies(home, realHome, recorded).catch((error: unknown) => {
            console.warn('[bots] skill copy manifest could not be updated after prune', error)
          })
        }
        continue
      }
      if (state === 'missing') {
        await mkdir(targetDir, { recursive: true })
      }
      if (found === 'agents') {
        await syncManagedAgentSkillsFolder({
          home,
          realHome,
          folder,
          targetDir,
          skills,
          recorded,
          manifestDirty,
          copyAgentsFolder: shouldCopyAgentsFolder,
          platform,
          createLink: (source, target, entry) =>
            createSkillLink(source, target, folder, entry, platform)
        })
        continue
      }
      for (const skill of skills) {
        const source = join(realHome, BOT_OWN_SKILLS_FOLDER, skill.entry)
        await createSkillLink(source, join(targetDir, skill.entry), folder, skill.entry, platform)
      }
    }
  })
}
