import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { isTuiAgent } from '../catalog/tui-agent-config'
import type { TuiAgent } from '../catalog/tui-agent'
import { AGENT_PERMISSION_CHOICES } from './tui-agent-permission-choice'
import {
  isValidAgentPermissionFolderPath,
  normalizeAgentPermissionFolderPath,
  normalizeAgentPermissionFolders,
  normalizeAgentPermissionProjects,
  type AgentPermissionScopeOverride
} from './agent-permission-scopes'

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

const PermissionChoiceSchema = lazyZodSchema(() => z.enum(AGENT_PERMISSION_CHOICES))

const TuiAgentKeySchema = lazyZodSchema(() =>
  z.custom<TuiAgent>((value) => typeof value === 'string' && isTuiAgent(value), {
    message: 'Unknown agent'
  })
)

const ProjectKeySchema = lazyZodSchema(() =>
  z
    .string()
    .trim()
    .min(1)
    .max(512)
    .refine((value) => !value.includes('\0') && !FORBIDDEN_KEYS.has(value), 'Invalid project ID')
)

export const AgentPermissionFolderPathSchema = lazyZodSchema(() =>
  z
    .string()
    .trim()
    .min(1)
    .max(4096)
    .refine(
      (value) => isValidAgentPermissionFolderPath(value),
      'Folder path must be an absolute path without .. segments'
    )
    .transform((value) => normalizeAgentPermissionFolderPath(value, { rejectTraversal: true })!)
)

const AgentPermissionScopeOverrideSchema = lazyZodSchema(() =>
  z
    .object({
      default: PermissionChoiceSchema.optional(),
      overrides: z.partialRecord(TuiAgentKeySchema, PermissionChoiceSchema).optional()
    })
    .strict()
)

export const AgentPermissionProjectsSchema = lazyZodSchema(() =>
  z
    .record(ProjectKeySchema, AgentPermissionScopeOverrideSchema)
    .refine((value) => Object.keys(value).length <= 512, 'Too many project permission overrides')
    .transform((value): Record<string, AgentPermissionScopeOverride> =>
      normalizeAgentPermissionProjects(value)
    )
)

export const AgentPermissionFoldersSchema = lazyZodSchema(() =>
  z
    .record(AgentPermissionFolderPathSchema, AgentPermissionScopeOverrideSchema)
    .refine((value) => Object.keys(value).length <= 512, 'Too many folder permission overrides')
    .transform((value): Record<string, AgentPermissionScopeOverride> =>
      normalizeAgentPermissionFolders(value)
    )
)
