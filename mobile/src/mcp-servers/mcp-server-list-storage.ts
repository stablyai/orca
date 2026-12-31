import * as z from 'zod'
import type { PersistedHostFamily } from '../query/host-query-persistence'
import type { PhoneMcpServerList } from './mcp-server-operations'

// Kept apart from use-mcp-servers-data so the page's first-paint keys don't pull the screen into boot.

const storedListSchema = z.looseObject({
  servers: z.array(
    z.looseObject({
      id: z.string(),
      name: z.string(),
      detail: z.string(),
      signIn: z.looseObject({ state: z.string() }).optional(),
      plugin: z.looseObject({ key: z.string(), name: z.string() }).optional(),
      agentsOff: z.array(z.string()),
      disabled: z.literal(true).optional(),
      workspaces: z.looseObject({ on: z.array(z.string()), off: z.array(z.string()) })
    })
  ),
  agentFiles: z.record(z.string(), z.boolean())
})

export const mcpServerListStorage: PersistedHostFamily<PhoneMcpServerList> = {
  family: 'mcpServers.list',
  persist: {
    version: 1,
    dataSchema: z.custom<PhoneMcpServerList>((list) => storedListSchema.safeParse(list).success),
    // Leave to write an agent's settings file only ever comes from a live read.
    strip: (list) => ({
      ...list,
      agentFiles: { grok: false, cursor: false, droid: false, antigravity: false }
    })
  }
}
