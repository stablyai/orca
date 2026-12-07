import * as z from 'zod'
import { parseBotTerminalReference } from '../../../../../src/shared/bots/bot-terminal-references'
import {
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../../src/shared/execution-host/execution-host'

// Forward tapped `terminal:` markdown links from WebView pages (Bot Items, Bot Chat) to the native shell's focus router.
export const BRIDGE_TERMINAL_OPEN_VERB = 'native.terminal.open'

const executionHostSchema = z
  .string()
  .min(1)
  .max(256)
  .refine((value): value is ExecutionHostId => parseExecutionHostId(value) !== null)

export const terminalOpenParamsSchema = z.strictObject({
  handle: z
    .string()
    .min(1)
    .max(140)
    .refine((value) => parseBotTerminalReference(`terminal:${value}`) !== null),
  environment: z.string().min(1).max(256).nullable(),
  origin: z
    .strictObject({
      hostId: z.string().min(1).max(256),
      executionHost: executionHostSchema.optional()
    })
    .nullable()
})

export const terminalOpenResultSchema = z.strictObject({
  accepted: z.boolean()
})

export type BridgeTerminalOpenParams = z.infer<typeof terminalOpenParamsSchema>
