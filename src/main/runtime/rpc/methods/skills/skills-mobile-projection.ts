import type {
  DiscoveredSkill,
  SkillDiscoveryResult,
  SkillDiscoveryTarget,
  SkillSourceKind
} from '../../../../../shared/skills/discovery/skills'
import { isNativeChatSkillForAgent } from '../../../../../shared/native-chat/input/commands/native-chat-skill-visibility'
import {
  boundPickerText,
  PICKER_DESCRIPTION_MAX_CHARS
} from '../../../../../shared/native-chat/input/composer/picker-text-bounds'
import {
  isTokenSafe,
  skillDirectoryName
} from '../../../../../shared/native-chat/input/composer/native-chat-reported-skill'
import { resolveReplySnapshot } from '../../workspace-client-views/content-snapshot-id'

export type CompactDiscoveredSkill = {
  name: string
  description: string | null
  sourceKind: SkillSourceKind
  skillFilePath: string
  pluginName?: string
  /** Basename only, included when plugin namespacing or unsafe frontmatter names require it. */
  directoryPath?: string
}

export type CompactSkillDiscoveryReply = {
  compact: true
  skills: CompactDiscoveredSkill[]
}

export type MobileSkillDiscoveryReply =
  | SkillDiscoveryResult
  | CompactSkillDiscoveryReply
  | (CompactSkillDiscoveryReply & { snapshotId: string })
  | { unchanged: true; snapshotId: string }

function boundSkillDescription(description: string | null): string | null {
  if (description === null) {
    return null
  }
  const bounded = boundPickerText(description, PICKER_DESCRIPTION_MAX_CHARS)
  return bounded === description ? description : bounded
}

function projectCompactSkill(skill: DiscoveredSkill): CompactDiscoveredSkill {
  const needsDirectoryName = skill.pluginName !== undefined || !isTokenSafe(skill.name)
  const directoryName = needsDirectoryName ? skillDirectoryName(skill) : ''
  return {
    name: skill.name,
    description: boundSkillDescription(skill.description),
    sourceKind: skill.sourceKind,
    skillFilePath: skill.skillFilePath,
    ...(skill.pluginName ? { pluginName: skill.pluginName } : {}),
    ...(directoryName ? { directoryPath: directoryName } : {})
  }
}

/** Trim mobile skill discovery payloads: Layer 1 preserves the full legacy schema for older phones;
 *  Layer 2 (`compact: true`) filters by agent on the host, strips unused paths/sources, and supports
 *  content-hashed `{ unchanged: true, snapshotId }` revalidation. */
export function projectMobileSkillDiscoveryResult(
  result: SkillDiscoveryResult,
  params: Pick<SkillDiscoveryTarget, 'agent' | 'compact' | 'afterSnapshotId'>,
  isMobile: boolean
): MobileSkillDiscoveryReply {
  if (params.compact === true) {
    const seenPaths = new Set<string>()
    const skills: CompactDiscoveredSkill[] = []
    for (const skill of result.skills) {
      if (!skill.installed) {
        continue
      }
      if (params.agent && !isNativeChatSkillForAgent(params.agent, skill, result)) {
        continue
      }
      if (seenPaths.has(skill.skillFilePath)) {
        continue
      }
      seenPaths.add(skill.skillFilePath)
      skills.push(projectCompactSkill(skill))
    }
    return resolveReplySnapshot<CompactSkillDiscoveryReply>(
      { compact: true, skills },
      params.afterSnapshotId
    )
  }
  if (!isMobile) {
    return result
  }
  // Legacy mobile builds require all DiscoveredSkill fields and `sources`; trim descriptions and dead rows only.
  return {
    ...result,
    skills: result.skills
      .filter((skill) => skill.installed)
      .map((skill) => {
        const description = boundSkillDescription(skill.description)
        return description === skill.description ? skill : { ...skill, description }
      }),
    sources: result.sources.filter((source) => source.exists)
  }
}
