import * as z from 'zod'
import { expandCompactSkillDiscovery } from '../../../../../../src/shared/skills/discovery/compact-skill-discovery'
import type {
  DiscoveredSkill,
  SkillDiscoverySource
} from '../../../../../../src/shared/skills/discovery/skills'
import {
  salvagedOptional,
  salvagingArray
} from '../../../../../../src/shared/validation/zod-salvage'

const skillProviders = z.array(z.enum(['codex', 'claude', 'agent-skills']))

const skillSourceKind = z.enum(['home', 'repo', 'bundled', 'plugin'])

const compactSkillRowSchema = z.looseObject({
  name: z.string(),
  description: salvagedOptional('description', z.string().nullable()),
  sourceKind: skillSourceKind,
  pluginName: salvagedOptional('pluginName', z.string()),
  rootIndex: salvagedOptional('rootIndex', z.number().int().nonnegative()),
  skillFilePath: z.string(),
  directoryPath: salvagedOptional('directoryPath', z.string()),
  invocationName: salvagedOptional('invocationName', z.string())
})

const legacySkillRowSchema = z.looseObject({
  id: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  providers: skillProviders,
  sourceKind: skillSourceKind,
  sourceLabel: z.string(),
  pluginName: salvagedOptional('pluginName', z.string()),
  rootPath: z.string(),
  rootPaths: z.array(z.string()).optional(),
  skillFolders: salvagedOptional(
    'skillFolders',
    z.array(z.looseObject({ rootPath: z.string(), name: z.string() }))
  ),
  directoryPath: z.string(),
  skillFilePath: z.string(),
  installed: z.boolean(),
  updatedAt: z.number().nullable()
})

const legacySourceRowSchema = z.looseObject({
  id: z.string(),
  label: z.string(),
  path: z.string(),
  sourceKind: skillSourceKind,
  providers: skillProviders,
  owner: z.string().nullable(),
  readers: salvagedOptional('readers', z.enum(['owner', 'borrowers'])),
  exists: z.boolean()
})

const unchangedReplySchema = z
  .looseObject({ unchanged: z.literal(true), snapshotId: z.string().min(1) })
  .transform(({ snapshotId }) => ({ kind: 'unchanged' as const, snapshotId }))

const compactReplySchema = z
  .looseObject({
    compact: z.literal(true),
    roots: z.array(z.string()),
    skills: salvagingArray(compactSkillRowSchema),
    snapshotId: salvagedOptional('snapshotId', z.string().min(1).max(128))
  })
  .transform(({ roots, skills, snapshotId }) => ({
    kind: 'compact' as const,
    snapshotId: snapshotId ?? null,
    skills: expandCompactSkillDiscovery(roots, skills)
  }))

const legacyReplySchema = z
  .looseObject({
    skills: salvagingArray(legacySkillRowSchema),
    sources: salvagingArray(legacySourceRowSchema)
  })
  .transform(({ skills, sources }) => ({
    kind: 'full' as const,
    snapshotId: null,
    skills,
    sources
  }))

export type MobileSkillDiscoveryReply =
  | { kind: 'unchanged'; snapshotId: string }
  | { kind: 'compact'; snapshotId: string | null; skills: DiscoveredSkill[] }
  | { kind: 'full'; snapshotId: null; skills: DiscoveredSkill[]; sources: SkillDiscoverySource[] }

// Dispatch on wire tag before parsing rows so large legacy replies from old hosts are never parsed twice.
export const skillDiscoveryReplySchema: z.ZodType<MobileSkillDiscoveryReply> = z
  .unknown()
  .transform((value, ctx) => {
    const schema =
      typeof value === 'object' && value !== null
        ? 'unchanged' in value && value.unchanged === true
          ? unchangedReplySchema
          : 'compact' in value && value.compact === true
            ? compactReplySchema
            : legacyReplySchema
        : legacyReplySchema
    const parsed = schema.safeParse(value)
    if (!parsed.success) {
      for (const issue of parsed.error.issues) {
        ctx.addIssue({ ...issue })
      }
      return z.NEVER
    }
    return parsed.data
  })
