import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'

export const ACP_KEPT_SERVER_STATE_FILE = '.orca-sessions.json'
export const MAX_KEPT_WORK_IDS = 128

const keptPromptSchema = lazyZodSchema(() =>
  z.object({
    requestId: z.int().positive(),
    clientMessageId: z.string(),
    commandTurnId: z.string().min(1).optional(),
    sentAtSeq: z.int().nonnegative(),
    settledAtSeq: z.int().nonnegative().optional()
  })
)

const keptSessionSchema = lazyZodSchema(() =>
  z.object({
    chatId: z.string().min(1),
    workload: z.string().min(1),
    providerSessionId: z.string().min(1),
    startMethod: z.enum(['session/new', 'session/load', 'session/resume']),
    startResponse: z.record(z.string(), z.unknown()),
    updates: z
      .array(
        z.object({ sessionId: z.string().optional(), update: z.record(z.string(), z.unknown()) })
      )
      .max(8),
    modelId: z.string().nullable(),
    prompts: z.array(keptPromptSchema),
    openWork: z.object({
      tasks: z.array(z.string()).max(MAX_KEPT_WORK_IDS),
      subagents: z.array(z.string()).max(MAX_KEPT_WORK_IDS)
    })
  })
)

const serverStateSchema = lazyZodSchema(() =>
  z.object({
    version: z.literal(1),
    specKey: z.string().min(1),
    accountKey: z.string().optional(),
    authenticatedMethods: z.array(z.string()).max(16),
    sessions: z.record(z.string(), keptSessionSchema)
  })
)

export type KeptAcpSharedPrompt = z.infer<typeof keptPromptSchema>
export type KeptAcpSharedSessionState = z.infer<typeof keptSessionSchema>
export type KeptAcpSharedServerState = z.infer<typeof serverStateSchema>

export async function loadAcpSharedServerKeepState(
  folderPath: string
): Promise<KeptAcpSharedServerState | null> {
  try {
    const raw = await readFile(join(folderPath, ACP_KEPT_SERVER_STATE_FILE), 'utf8')
    return serverStateSchema.safeParse(JSON.parse(raw)).data ?? null
  } catch {
    return null
  }
}
