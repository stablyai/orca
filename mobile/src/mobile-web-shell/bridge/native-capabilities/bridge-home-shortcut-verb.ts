import * as z from 'zod'

// The page names a bot and the shell reads and draws it, so no picture crosses the bridge.
// `supported` is false on iOS and on launchers that pin nothing; the page then shows no row.
export const BRIDGE_HOME_SHORTCUT_VERB = 'native.homeshortcut.act'

export const homeShortcutParamsSchema = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('status') }),
  z.strictObject({
    action: z.literal('pin-bot'),
    botId: z.string().min(1).max(128),
    executionHost: z.templateLiteral(['runtime:', z.string().min(1)]).optional()
  })
])

export type BridgePinBotParams = Omit<
  Extract<z.infer<typeof homeShortcutParamsSchema>, { action: 'pin-bot' }>,
  'action'
>

export const homeShortcutStatusResultSchema = z.strictObject({ supported: z.boolean() })
/** `requested`: the launcher took the request; whether the user then adds it is theirs. */
export const homeShortcutPinResultSchema = z.strictObject({ requested: z.boolean() })
export const homeShortcutResultSchema = z.union([
  homeShortcutStatusResultSchema,
  homeShortcutPinResultSchema
])

// `desktop`: the shell reads the bot from its computer before it asks the launcher.
export const homeShortcutVerbSpec = {
  params: homeShortcutParamsSchema,
  result: homeShortcutResultSchema,
  desktop: true
} as const
