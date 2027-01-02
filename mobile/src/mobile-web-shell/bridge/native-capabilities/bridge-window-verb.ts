import * as z from 'zod'
import { BRIDGE_MAX_ROUTE_HREF_CHARS } from '../protocol/bridge-caps'

// The page runs inside the native WebView on Android, so it asks the shell to open another
// Orca window instead of reaching the native module itself.
export const BRIDGE_WINDOW_OPEN_VERB = 'native.window.open'
export const BRIDGE_WINDOW_SPLIT_GRANT = 'window.split'

export const windowOpenParamsSchema = z.strictObject({
  route: z.string().min(1).max(BRIDGE_MAX_ROUTE_HREF_CHARS),
  sideBySide: z.boolean()
})
export const windowOpenResultSchema = z.strictObject({ opened: z.boolean() })
