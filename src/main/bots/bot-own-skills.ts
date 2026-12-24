// A bot's own skills: one folder in its home, skills/<name>/SKILL.md, linked as a whole into
// each agent's skills folder so skills added mid-chat load without restarting. For Antigravity on
// Windows, where `agy` skips junctions/symlinks, `.agents/skills/<name>` is materialized as a
// tracked copy instead. Legacy agent folders holding real files stay in per-skill link mode.
import { lstat, mkdir, readdir, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import {
  BOT_AGENT_SKILLS_FOLDERS,
  BOT_OWN_SKILLS_FOLDER,
  type BotAgentSkillsFolder
} from '../../shared/bots/bot-package'
import type { BotOwnSkillsView } from '../../shared/bots/bot-skill-projects'
import {
  normalizeManagedAgentSkills,
  pruneOrphanedSkillCopies,
  recoverPendingSkillCopyBackups,
  syncManagedAgentSkillsFolder
} from './bot-own-skill-copies'
import { readOwnSkillsDir, resolveSkillFolder, type OwnSkillsDir } from './bot-own-skill-source'
import { readManagedSkillCopies, writeManagedSkillCopies } from './bot-skill-copy-manifest'
import { readAdmittedOwnSkillFast } from './bot-skill-copy-stat-cache'
import { normalizeSkillEntryKey, sameSkillPath } from './bot-skill-copy-tree'
import {
  createSkillLink,
  pruneDanglingSkillLinks,
  syncSkillsDirLink
} from './bot-own-skills-dir-link'
import {
  coalescedLink,
  trySyncScopedOwnSkillCopies,
  type CoalescedLinkRequest
} from './bot-own-skills-scoped-sync'
import { resolveBotHomeForSkills } from './bot-own-skills-suspend'
import { type ScannedSkill, scanSkillsFolder } from './bot-skill-projects'

export type LinkBotOwnSkillsOptions = {
  agent?: string
  platform?: NodeJS.Platform
  /** Only reconcile `.agents/skills` (skipping `.claude/skills`), for mid-chat copy syncs. */
  agentsFolderOnly?: boolean
  /** Skip creating a missing `skills/` folder (so mid-chat syncs never recreate deleted homes). */
  createMissingSkillsDir?: boolean
  /** Scope a copy-mode `.agents/skills` sync to only these top-level `skills/` entry names. */
  changedEntries?: ReadonlySet<string>
  /** Notified when copy reconciliation is skipped (e.g. manifest unreadable) so callers can retry. */
  onIncomplete?: () => void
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

/** skills/'s own skills: folders right under it, or off Windows links there to one, holding a SKILL.md.
 *  Null when skills/ links to a folder Orca may not list, such as a protected one on macOS. */
async function ownSkillEntries(
  skillsDir: OwnSkillsDir,
  platform: NodeJS.Platform = process.platform,
  onUnreadable?: () => void
): Promise<BotOwnSkills['skills'] | null> {
  if (skillsDir.state !== 'found') {
    return []
  }
  const { folder: skillsFolder, linked } = skillsDir
  const entries = await readdir(skillsFolder, { withFileTypes: true }).catch((error: unknown) => {
    if (!linked) {
      throw error
    }
    console.warn('[bots] the folder skills/ links to could not be listed', error)
    onUnreadable?.()
    return null
  })
  if (!entries) {
    return null
  }
  const dirs = entries.filter(
    (entry) =>
      (entry.isDirectory() || (platform !== 'win32' && entry.isSymbolicLink())) &&
      !entry.name.startsWith('.')
  )
  const skills: BotOwnSkills['skills'] = []
  for (let i = 0; i < dirs.length; i += 8) {
    const batch = await Promise.all(
      dirs.slice(i, i + 8).map(async (entry) => {
        const path = join(skillsFolder, entry.name)
        const folder = entry.isDirectory() ? path : await resolveSkillFolder(path, onUnreadable)
        const skill =
          folder &&
          (await readAdmittedOwnSkillFast(join(folder, 'SKILL.md'), folder, platform, onUnreadable))
        return skill ? [{ ...skill, entry: entry.name }] : []
      })
    )
    skills.push(...batch.flat())
  }
  return skills.sort((a, b) => a.name.localeCompare(b.name))
}

/** skills/'s own skill folders, resolved, for an agent that is handed them rather than reading the
 *  links: Pi loads a folder's .agents/skills only once the user trusts it, which a chat can't ask. */
export async function botOwnSkillFolders(home: string): Promise<string[]> {
  const skills = await ownSkillEntries(
    await readOwnSkillsDir(await realpath(home), process.platform)
  )
  return (skills ?? []).map((skill) => skill.folder)
}

/** The bot's skills as Settings and Share both read them: skills/, then every skill each agent's
 *  folder reaches (its links or managed copies into skills/ included), one entry per folder. */
export async function readBotOwnSkills(
  home: string,
  signal?: AbortSignal,
  platform: NodeJS.Platform = process.platform
): Promise<BotOwnSkills> {
  const realHome = await realpath(home)
  const skills = (await ownSkillEntries(await readOwnSkillsDir(realHome, platform), platform)) ?? []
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
  // Two links in skills/ can reach one folder.
  const ownByFolder = new Map(own.skills.map((skill) => [skill.folder, skill]))
  const agentOnly = new Map<string, BotOwnSkillsView['agentOnly'][number]>()
  for (const skill of own.agentFound) {
    if (!ownByFolder.has(skill.folder) && !agentOnly.has(skill.folder)) {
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
    skills: [...ownByFolder.values()].map(({ name, description, folder }) => ({
      name,
      description,
      folder,
      loadedBy: loadedBy(folder)
    })),
    agentOnly: [...agentOnly.values()]
  }
}

/** Links each agent's skills folder directly to skills/ (migrating per-skill link folders cleanly),
 *  keeping per-skill fallback for legacy real folders and tracked copies for Windows Antigravity. */
export async function linkBotOwnSkills(
  home: string,
  options: LinkBotOwnSkillsOptions = {}
): Promise<void> {
  const platform = options.platform ?? process.platform
  const realHome = await resolveBotHomeForSkills(home, platform)
  if (!realHome) {
    return
  }
  const lockKey = `${platform}:${platform === 'win32' ? realHome.toLowerCase() : realHome}`
  const request: CoalescedLinkRequest = {
    copy: platform === 'win32' && options.agent === 'antigravity',
    agentsFolderOnly: options.agentsFolderOnly === true,
    createMissingSkillsDir: options.createMissingSkillsDir !== false,
    changedEntries:
      options.changedEntries !== undefined ? new Set(options.changedEntries) : undefined,
    onIncomplete: options.onIncomplete ? [options.onIncomplete] : []
  }
  return coalescedLink(lockKey, home, realHome, platform, request, async (req) => {
    const notifyIncomplete = () => req.onIncomplete.forEach((cb) => cb())
    const skillsDir = await readOwnSkillsDir(realHome, platform)
    if (skillsDir.state === 'unreadable') {
      notifyIncomplete()
      return
    }
    const manifest = await readManagedSkillCopies(home, realHome)
    const recorded = manifest.status === 'ok' ? manifest.entries : null
    if (
      req.copy &&
      req.agentsFolderOnly &&
      req.changedEntries !== undefined &&
      (await trySyncScopedOwnSkillCopies({
        home,
        realHome,
        skillsState: skillsDir.state === 'found' ? 'real' : skillsDir.state,
        recorded,
        changedEntries: req.changedEntries,
        platform,
        onIncomplete: req.onIncomplete
      }))
    ) {
      return
    }
    const skills = await ownSkillEntries(skillsDir, platform, notifyIncomplete)
    if (!skills) {
      return
    }
    if (skillsDir.state === 'missing' && req.createMissingSkillsDir) {
      await mkdir(join(realHome, BOT_OWN_SKILLS_FOLDER)).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'EEXIST') {
          throw error
        }
      })
    }
    const activeKeys = new Set(skills.map((skill) => normalizeSkillEntryKey(skill.entry, platform)))
    for (const [found, folder] of AGENT_FOLDERS) {
      if (req.agentsFolderOnly && found !== 'agents') {
        continue
      }
      if (found === 'agents' && req.copy && recorded === null) {
        console.warn('[bots] skill copy manifest unreadable; skipping sync', folder)
        notifyIncomplete()
        continue
      }
      const targetDir = join(realHome, ...folder.split('/'))
      if (skillsDir.state === 'found' && sameSkillPath(skillsDir.folder, targetDir, platform)) {
        // skills/ links here: replacing this folder with a link back would lose it.
        continue
      }
      let manifestDirty = false
      if (found === 'agents' && recorded && recorded.size > 0) {
        const base = {
          home,
          realHome,
          agentSkillsDir: targetDir,
          recorded,
          platform,
          onIncomplete: notifyIncomplete
        }
        const recovered = await recoverPendingSkillCopyBackups(base)
        manifestDirty = (await pruneOrphanedSkillCopies({ ...base, activeKeys })) || recovered
      }
      const { state, linked: dirLinked } = await syncSkillsDirLink(home, realHome, folder, {
        canLink: skillsDir.state !== 'other',
        useCopies: found === 'agents' && req.copy,
        keepReal: found === 'agents' && recorded !== null && recorded.size > 0,
        platform,
        ...(found === 'agents' && req.copy ? { onIncomplete: notifyIncomplete } : {})
      })
      if (!dirLinked && state === 'real') {
        await pruneDanglingSkillLinks(
          realHome,
          targetDir,
          folder,
          activeKeys,
          platform,
          found === 'agents' && req.copy ? notifyIncomplete : undefined
        )
      }
      if (dirLinked || skills.length === 0 || state === 'other') {
        if (manifestDirty && recorded) {
          await writeManagedSkillCopies(home, realHome, recorded).catch((error: unknown) => {
            console.warn('[bots] skill copy manifest could not be updated after prune', error)
            notifyIncomplete()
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
          copyAgentsFolder: req.copy,
          platform,
          onIncomplete: notifyIncomplete,
          createLink: (source, target, entry) =>
            createSkillLink(source, target, folder, entry, platform).then(() => {})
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
