import { join } from 'node:path'
import type { AgentSessionRecord } from '../../shared/agent-session/lifecycle/agent-session-record'
import type { Bot } from '../../shared/bot-types'
import { isPathInsideOrEqual } from '../../shared/file-access/cross-platform-path'
import type { Repo } from '../../shared/repository/repo-types'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { linkedSkillsSection, type LinkedSkills } from '../native-chat/native-chat-skill-roots'
import { getProfileUserDataPath } from '../orca-profiles/profile-storage-paths'
import { resolvePhysicalPathUnderRoot } from './bot-home-physical-containment'
import { linkBotOwnSkills, readBotOwnSkills } from './bot-own-skills'
import {
  botLinkedSkillsFolder,
  linkedSkillListing,
  linkedSkillProjects,
  type ScannedSkill
} from './bot-skill-projects'

const safeBotFolderName = (botId: string): string =>
  botId.replace(/[^A-Za-z0-9._-]+/g, '-') || 'bot'

/** Dedicated linked-skills directory for external-directory bot sessions (includes the bot's own skills). */
export function botExternalSkillsFolder(botId: string): string {
  return join(getProfileUserDataPath(), 'bot-external-skills', safeBotFolderName(botId))
}

export function isBotSessionOutsideHome(
  bot: Pick<Bot, 'folderWorkspaceId'>,
  homePath: string,
  record: Pick<AgentSessionRecord, 'location' | 'launchDirectory'>
): boolean {
  if (record.location.workspaceId !== folderWorkspaceKey(bot.folderWorkspaceId)) {
    return true
  }
  return (
    record.launchDirectory !== undefined && !isPathInsideOrEqual(homePath, record.launchDirectory)
  )
}

function uniqueSortedSkills(skills: readonly ScannedSkill[]): ScannedSkill[] {
  const byFolder = new Map<string, ScannedSkill>()
  for (const skill of skills) {
    if (!byFolder.has(skill.folder)) {
      byFolder.set(skill.folder, {
        name: skill.name,
        description: skill.description,
        skillFile: skill.skillFile,
        folder: skill.folder
      })
    }
  }
  return [...byFolder.values()].sort((a, b) => a.name.localeCompare(b.name))
}

async function filterContainedSkills<T extends ScannedSkill>(
  homePath: string,
  skills: readonly T[]
): Promise<T[]> {
  const kept: T[] = []
  for (const skill of skills) {
    const inside = await resolvePhysicalPathUnderRoot(homePath, skill.folder).then(
      () => true,
      () => false
    )
    if (inside) {
      kept.push(skill)
    }
  }
  return kept
}

export async function collectBotOwnScannedSkills(
  homePath: string,
  botsRoot?: string
): Promise<{
  shared: ScannedSkill[]
  claudeOnly: ScannedSkill[]
  agentsOnly: ScannedSkill[]
}> {
  const realHome =
    botsRoot !== undefined ? await resolvePhysicalPathUnderRoot(botsRoot, homePath) : homePath
  await linkBotOwnSkills(realHome, botsRoot).catch(() => {})
  const own = await readBotOwnSkills(realHome).catch(() => null)
  if (!own) {
    return { shared: [], claudeOnly: [], agentsOnly: [] }
  }
  const shared = uniqueSortedSkills(await filterContainedSkills(realHome, own.skills))
  const sharedFolders = new Set(shared.map((skill) => skill.folder))
  const containedAgentFound = await filterContainedSkills(realHome, own.agentFound)
  const claudeOnly = uniqueSortedSkills(
    containedAgentFound.filter(
      (skill) => skill.found === 'claude' && !sharedFolders.has(skill.folder)
    )
  )
  const agentsOnly = uniqueSortedSkills(
    containedAgentFound.filter(
      (skill) => skill.found === 'agents' && !sharedFolders.has(skill.folder)
    )
  )
  return { shared, claudeOnly, agentsOnly }
}

export async function syncBotSessionSkills(
  bot: Pick<Bot, 'id' | 'name' | 'folderWorkspaceId' | 'skillProjects'>,
  repos: readonly Repo[],
  homePath: string,
  outsideHome: boolean,
  options?: { provider?: string; botsRoot?: string }
): Promise<LinkedSkills> {
  if (!outsideHome) {
    return linkedSkillProjects(bot, repos, botLinkedSkillsFolder(bot.id))
  }
  const own = await collectBotOwnScannedSkills(homePath, options?.botsRoot)
  const listedSkills = uniqueSortedSkills([
    ...own.shared,
    ...(options?.provider === 'claude' ? own.claudeOnly : own.agentsOnly)
  ])
  const hasAnyOwn = own.shared.length > 0 || own.claudeOnly.length > 0 || own.agentsOnly.length > 0
  return linkedSkillProjects(
    bot,
    repos,
    botExternalSkillsFolder(bot.id),
    hasAnyOwn
      ? {
          name: bot.name,
          repoPath: homePath,
          shared: own.shared,
          claudeOnly: own.claudeOnly,
          agentsOnly: own.agentsOnly,
          listedSkills
        }
      : undefined
  )
}

export async function resolveListedBotSkillsSection(input: {
  bot: Bot | undefined
  botId: string
  projects: readonly string[]
  repos: readonly Repo[]
  liveState: { outsideHome: boolean; provider: string } | undefined
  botsRoot: string
  homePath?: string
}): Promise<string | null> {
  if (input.liveState === undefined) {
    const linked = await linkedSkillListing(input.projects, input.repos)
    return linkedSkillsSection(linked, linked)
  }
  const linked =
    input.liveState.outsideHome && input.bot && input.homePath
      ? await syncBotSessionSkills(
          { ...input.bot, skillProjects: [...input.projects] },
          input.repos,
          input.homePath,
          true,
          { provider: input.liveState.provider, botsRoot: input.botsRoot }
        )
      : await linkedSkillProjects(
          { skillProjects: [...input.projects] },
          input.repos,
          botLinkedSkillsFolder(input.botId)
        )
  return linkedSkillsSection(linked.projects, [], true)
}
