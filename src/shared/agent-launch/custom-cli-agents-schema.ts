import * as z from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import {
  CONTROL_NEWLINE_RE,
  CUSTOM_CLI_ENV_KEY_RE,
  CUSTOM_CLI_FIELD_LIMITS,
  CUSTOM_CLI_HOOK_PRESETS,
  CUSTOM_CLI_PROMPT_MODES,
  FORBIDDEN_CLI_ENV_KEYS,
  MAX_CUSTOM_CLI_AGENTS,
  MAX_CUSTOM_CLI_ARGS,
  MAX_CUSTOM_CLI_ENV,
  isValidCustomCliAgentId,
  isValidCustomCliIconUrl
} from './custom-cli-agents'

export const customCliAgentConfigSchema = lazyZodSchema(() =>
  z.object({
    id: z
      .string()
      .trim()
      .refine((id) => isValidCustomCliAgentId(id), 'Invalid custom CLI agent id'),
    name: z.string().trim().min(1).max(CUSTOM_CLI_FIELD_LIMITS.name),
    command: z
      .string()
      .trim()
      .min(1)
      .max(CUSTOM_CLI_FIELD_LIMITS.command)
      .refine((value) => !CONTROL_NEWLINE_RE.test(value), 'Command cannot contain newlines'),
    args: z.array(z.string().max(CUSTOM_CLI_FIELD_LIMITS.arg)).max(MAX_CUSTOM_CLI_ARGS).default([]),
    detectCmd: z
      .string()
      .trim()
      .min(1)
      .max(CUSTOM_CLI_FIELD_LIMITS.detectCmd)
      .refine(
        (value) => !CONTROL_NEWLINE_RE.test(value),
        'Detection command cannot contain newlines'
      )
      .optional(),
    expectedProcess: z
      .string()
      .trim()
      .min(1)
      .max(CUSTOM_CLI_FIELD_LIMITS.expectedProcess)
      .optional(),
    env: z
      .record(
        z
          .string()
          .regex(CUSTOM_CLI_ENV_KEY_RE, 'Invalid environment variable name')
          .refine(
            (key) => !FORBIDDEN_CLI_ENV_KEYS.has(key),
            'Unsupported environment variable name'
          ),
        z.string().max(CUSTOM_CLI_FIELD_LIMITS.envValue)
      )
      .refine(
        (record) => Object.keys(record).length <= MAX_CUSTOM_CLI_ENV,
        'Too many environment variables'
      )
      .optional(),
    promptInjectionMode: z.enum(CUSTOM_CLI_PROMPT_MODES).optional(),
    promptFlag: z.string().trim().min(1).max(CUSTOM_CLI_FIELD_LIMITS.promptFlag).optional(),
    hookPreset: z.enum(CUSTOM_CLI_HOOK_PRESETS).optional(),
    iconUrl: z
      .string()
      .trim()
      .refine((value) => isValidCustomCliIconUrl(value), 'Invalid icon URL')
      .optional(),
    iconMonochrome: z.boolean().optional()
  })
)

export const customCliAgentsSchema = lazyZodSchema(() =>
  z.array(customCliAgentConfigSchema).max(MAX_CUSTOM_CLI_AGENTS)
)
