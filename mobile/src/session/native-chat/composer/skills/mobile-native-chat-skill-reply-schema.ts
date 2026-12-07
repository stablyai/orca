import * as z from 'zod'
import { salvagingArray } from '../../../../../../src/shared/validation/zod-salvage'

const skillProviders = z.array(z.enum(['codex', 'claude', 'agent-skills']))

const skillSourceKind = z.enum(['home', 'repo', 'bundled', 'plugin'])

const fullSkillDiscoveryReplySchema = z
  .looseObject({
    skills: salvagingArray(
      z.looseObject({
        id: z.string(),
        name: z.string(),
        description: z.string().nullable(),
        providers: skillProviders,
        sourceKind: skillSourceKind,
        sourceLabel: z.string(),
        pluginName: z.string().optional(),
        rootPath: z.string(),
        rootPaths: z.array(z.string()).optional(),
        directoryPath: z.string(),
        skillFilePath: z.string(),
        installed: z.boolean(),
        updatedAt: z.number().nullable()
      })
    ),
    sources: salvagingArray(
      z.looseObject({
        id: z.string(),
        label: z.string(),
        path: z.string(),
        sourceKind: skillSourceKind,
        providers: skillProviders,
        owner: z.string().nullable(),
        exists: z.boolean()
      })
    )
  })
  .transform(({ skills, sources }) => ({
    kind: 'full' as const,
    skills,
    sources
  }))

const compactSkillDiscoveryReplySchema = z
  .looseObject({
    compact: z.literal(true),
    snapshotId: z.string().optional(),
    skills: salvagingArray(
      z.looseObject({
        name: z.string(),
        description: z.string().nullable(),
        sourceKind: skillSourceKind,
        skillFilePath: z.string(),
        pluginName: z.string().optional(),
        directoryPath: z.string().optional()
      })
    )
  })
  .transform(({ snapshotId, skills }) => ({
    kind: 'compact' as const,
    ...(snapshotId ? { snapshotId } : {}),
    skills
  }))

const unchangedSkillDiscoveryReplySchema = z
  .looseObject({
    unchanged: z.literal(true),
    snapshotId: z.string()
  })
  .transform(({ snapshotId }) => ({
    kind: 'unchanged' as const,
    snapshotId
  }))

// Rows a newer host shapes differently drop alone; compact replies carry host-filtered picker rows
// and optional snapshotId for `{ unchanged: true }` revalidation.
export const skillDiscoveryReplySchema = z.union([
  unchangedSkillDiscoveryReplySchema,
  compactSkillDiscoveryReplySchema,
  fullSkillDiscoveryReplySchema
])

export type SkillDiscoveryReply = z.infer<typeof skillDiscoveryReplySchema>
