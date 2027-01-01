// A bot's own skills: one folder in its home, skills/<name>/SKILL.md, linked as a whole into
// each agent's skills folder so skills added mid-chat load without restarting. For Antigravity on
// Windows, where `agy` skips junctions/symlinks, `.agents/skills/<name>` is materialized as a
// tracked copy instead. Legacy agent folders holding real files stay in per-skill link mode.
import { lstat, mkdir, readdir, realpath } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import {
  BOT_AGENT_SKILLS_FOLDERS,
  BOT_OWN_SKILLS_FOLDER,
  type BotAgentSkillsFolder
} from '#shared/bots/sharing/bot-package'
import type { BotOwnSkillsView } from '#shared/bots/skills/bot-skill-projects'
import { realFolderUnderRoot } from '../../filesystem/real-folder-under-root'
import {
  normalizeManagedAgentSkills,
  pruneOrphanedSkillCopies,
  recoverPendingSkillCopyBackups,
  syncManagedAgentSkillsFolder
} from './bot-own-skill-copies'
import { readManagedSkillCopies, writeManagedSkillCopies } from './bot-skill-copy-manifest'
import { readAdmittedOwnSkillFast } from './bot-skill-copy-stat-cache'
import { inspectPathState, normalizeSkillEntryKey } from './bot-skill-copy-tree'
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
import { readCapped, type ScannedSkill, scanSkillsFolder } from './bot-skill-projects'

type LinkBotOwnSkillsOptions = {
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

type BotOwnSkills = {
  skillsDir: string
  /** By folder name under skills/. */
  skills: (ScannedSkill & { entry: string })[]
  /** Every skill each agent's folder reaches, one entry per folder it was found in: a skill both
   *  folders reach is listed under each. */
  agentFound: (ScannedSkill & { found: BotAgentSkillsFolder })[]
}

const AGENT_FOLDERS: readonly (readonly [BotAgentSkillsFolder, string])[] = [
  ['claude', BOT_AGENT_SKILLS_FOLDERS.claude],
  ['agents', BOT_AGENT_SKILLS_FOLDERS.agents],
  ['gajae-code', BOT_AGENT_SKILLS_FOLDERS['gajae-code']]
]

/** skills/'s own skills: real folders right under it (never links) holding a SKILL.md. */
async function ownSkillEntries(
  home: string,
  realHome: string,
  platform: NodeJS.Platform = process.platform,
  verifiedReal = false,
  onUnreadable?: () => void
): Promise<BotOwnSkills['skills']> {
  if (
    !verifiedReal &&
    (await realFolderUnderRoot(home, realHome, [BOT_OWN_SKILLS_FOLDER])) !== 'real'
  ) {
    return []
  }
  const skillsDir = join(realHome, BOT_OWN_SKILLS_FOLDER)
  const dirs = (await readdir(skillsDir, { withFileTypes: true })).filter(
    (entry) => entry.isDirectory() && !entry.name.startsWith('.')
  )
  const skills: BotOwnSkills['skills'] = []
  for (let i = 0; i < dirs.length; i += 8) {
    const batch = await Promise.all(
      dirs.slice(i, i + 8).map(async (entry) => {
        const expected = join(skillsDir, entry.name)
        const skill = await readAdmittedOwnSkillFast(
          join(expected, 'SKILL.md'),
          expected,
          platform,
          onUnreadable
        )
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
  return (await ownSkillEntries(home, await realpath(home))).map((skill) => skill.folder)
}

export type BotOwnSkillText = Pick<ScannedSkill, 'name' | 'description'> & { body: string }

/** What each of skills/'s own skills says, for a run without tools; an unreadable one is left out. */
export async function botOwnSkillTexts(home: string): Promise<BotOwnSkillText[]> {
  const skills = await ownSkillEntries(home, await realpath(home))
  const texts: BotOwnSkillText[] = []
  for (const { name, description, skillFile } of skills) {
    const text = await readCapped(skillFile)
    // Checked again after the read: a link put there meanwhile could be any file.
    const real = await realpath(skillFile).catch(() => '')
    if (text !== null && dirname(real) === dirname(skillFile)) {
      const body = text.replace(/^\uFEFF?---\s*\n[\s\S]*?\n---\s*(?:\n|$)/, '').trim()
      texts.push({ name, description, body })
    }
  }
  return texts
}

/** The bot's skills as Settings and Share both read them: skills/, then every skill each agent's
 *  folder reaches (its links or managed copies into skills/ included), one entry per folder. */
export async function readBotOwnSkills(
  home: string,
  signal?: AbortSignal,
  platform: NodeJS.Platform = process.platform
): Promise<BotOwnSkills> {
  const realHome = await realpath(home)
  const skills = await ownSkillEntries(home, realHome, platform)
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
  const missing = own.skills.length === 0 && !(await lstat(own.skillsDir).catch(() => null))
  const opens = missing && first ? join(home, BOT_AGENT_SKILLS_FOLDERS[first]) : own.skillsDir
  return {
    skillsDir: opens,
    ...(missing && !first ? { skillsDirMissing: true as const } : {}),
    skills: own.skills.map(({ name, description, folder }) => ({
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
    gajaeCode: options.agent === 'gajae-code',
    agentsFolderOnly: options.agentsFolderOnly === true,
    createMissingSkillsDir: options.createMissingSkillsDir !== false,
    changedEntries:
      options.changedEntries !== undefined ? new Set(options.changedEntries) : undefined,
    onIncomplete: options.onIncomplete ? [options.onIncomplete] : []
  }
  return coalescedLink(lockKey, home, realHome, platform, request, async (req) => {
    const notifyIncomplete = () => req.onIncomplete.forEach((cb) => cb())
    const skillsPathState = await inspectPathState(join(realHome, BOT_OWN_SKILLS_FOLDER))
    if (skillsPathState.state === 'unreadable') {
      notifyIncomplete()
      return
    }
    const skillsState = await realFolderUnderRoot(home, realHome, [BOT_OWN_SKILLS_FOLDER])
    const manifest = await readManagedSkillCopies(home, realHome)
    const recorded = manifest.status === 'ok' ? manifest.entries : null
    if (
      req.copy &&
      req.agentsFolderOnly &&
      req.changedEntries !== undefined &&
      (await trySyncScopedOwnSkillCopies({
        home,
        realHome,
        skillsState,
        recorded,
        changedEntries: req.changedEntries,
        platform,
        onIncomplete: req.onIncomplete
      }))
    ) {
      return
    }
    const skills =
      skillsState === 'real'
        ? await ownSkillEntries(home, realHome, platform, true, notifyIncomplete)
        : []
    if (skillsState === 'missing' && req.createMissingSkillsDir) {
      await mkdir(join(realHome, BOT_OWN_SKILLS_FOLDER)).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'EEXIST') {
          throw error
        }
      })
    }
    const activeKeys = new Set(skills.map((skill) => normalizeSkillEntryKey(skill.entry, platform)))
    for (const [found, folder] of AGENT_FOLDERS) {
      // Only Gajae Code reads .gjc/skills, so no other bot's home gets that folder.
      if (
        (req.agentsFolderOnly && found !== 'agents') ||
        (found === 'gajae-code' && !req.gajaeCode)
      ) {
        continue
      }
      if (found === 'agents' && req.copy && recorded === null) {
        console.warn('[bots] skill copy manifest unreadable; skipping sync', folder)
        notifyIncomplete()
        continue
      }
      const targetDir = join(realHome, ...folder.split('/'))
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
        canLink: skillsState !== 'other',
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
