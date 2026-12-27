import type { AgentType } from '../../../../../shared/agent-status/contracts/agent-status-types'
import { getNativeChatAgentProfile } from '../../../../../shared/native-chat/input/commands/native-chat-agent-profiles'
import { nativeChatSkillsForAgent } from '../../../../../shared/native-chat/input/commands/native-chat-skill-visibility'
import { boundPickerText } from '../../../../../shared/native-chat/input/composer/bound-picker-text'
import {
  isTokenSafe,
  skillDirectoryName
} from '../../../../../shared/native-chat/input/composer/native-chat-reported-skill'
import type {
  CompactDiscoveredSkill,
  CompactSkillDiscoveryResult
} from '../../../../../shared/skills/discovery/compact-skill-discovery'
import type { SkillDiscoveryResult } from '../../../../../shared/skills/discovery/skills'

function hasRootPrefix(filePath: string, rootPath: string): boolean {
  if (!rootPath || !filePath.startsWith(rootPath) || filePath.length <= rootPath.length) {
    return false
  }
  const last = rootPath.at(-1)
  if (last === '/' || last === '\\') {
    return true
  }
  const next = filePath[rootPath.length]
  return next === '/' || next === '\\'
}

/** Layer 1 backward-compatible diet for older mobile builds: bound descriptions without changing schema. */
export function boundSkillDiscoveryDescriptions(
  result: SkillDiscoveryResult
): SkillDiscoveryResult {
  return {
    ...result,
    skills: result.skills.map((skill) => ({
      ...skill,
      description: boundPickerText(skill.description) ?? null
    }))
  }
}

/** Opt-in `skills.discover-compact.v1` reply: agent-filtered, root-deduplicated, and free of volatile timestamps. */
export function compactSkillDiscoveryReply(
  result: SkillDiscoveryResult,
  agent?: AgentType
): CompactSkillDiscoveryResult {
  const roots: string[] = []
  const rootIndices = new Map<string, number>()
  const internRoot = (rootPath: string): number => {
    const existing = rootIndices.get(rootPath)
    if (existing !== undefined) {
      return existing
    }
    const index = roots.length
    roots.push(rootPath)
    rootIndices.set(rootPath, index)
    return index
  }

  const namePrefix = agent ? (getNativeChatAgentProfile(agent)?.skillNamePrefix ?? '') : ''
  const skills: CompactDiscoveredSkill[] = []
  for (const skill of agent ? nativeChatSkillsForAgent(agent, result) : result.skills) {
    if (!skill.installed) {
      continue
    }
    const description = boundPickerText(skill.description)
    const needsDirectoryName =
      Boolean(skill.pluginName) || !isTokenSafe(`${namePrefix}${skill.name}`)
    const directoryName = needsDirectoryName ? skillDirectoryName(skill) : ''
    const hasRoot = hasRootPrefix(skill.skillFilePath, skill.rootPath)
    skills.push({
      name: skill.name,
      ...(description ? { description } : {}),
      sourceKind: skill.sourceKind,
      ...(skill.pluginName ? { pluginName: skill.pluginName } : {}),
      ...(hasRoot
        ? {
            rootIndex: internRoot(skill.rootPath),
            skillFilePath: skill.skillFilePath.slice(skill.rootPath.length)
          }
        : { skillFilePath: skill.skillFilePath }),
      ...(directoryName ? { directoryPath: directoryName } : {}),
      ...(skill.invocationName ? { invocationName: skill.invocationName } : {})
    })
  }
  return { compact: true, roots, skills }
}
