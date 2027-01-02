import * as z from 'zod'
import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'

const agentChoiceSchema = z.object({
  agent: z.string().refine((id) => id === '__blank__' || isTuiAgent(id)),
  model: z.string().optional(),
  modelLabel: z.string().optional(),
  effort: z.string().optional(),
  contextWindow: z.string().optional()
})
const botChoiceSchema = z.object({
  key: z.string(),
  hostKey: z.string(),
  name: z.string(),
  computer: z.string().optional()
})

export type LauncherAgentChoice = z.infer<typeof agentChoiceSchema>
export type LauncherBotChoice = z.infer<typeof botChoiceSchema>

function readChoice<T>(schema: z.ZodType<T>, saved: string): T | null {
  try {
    return saved ? schema.parse(JSON.parse(saved)) : null
  } catch {
    return null
  }
}

export const readAgentChoice = (saved: string) => readChoice(agentChoiceSchema, saved)
export const readBotChoice = (saved: string) => readChoice(botChoiceSchema, saved)
