import {
  BRIDGE_TERMINAL_FONT_CHUNK_BYTES,
  terminalFontReadParamsSchema
} from '../../mobile-web-shell/bridge/native-capabilities/bridge-native-verbs'
import { readImportedTerminalFontChunk } from './imported-terminal-font-files'

/** The device side of `native.font.read`: one range of the font the user imported. */
export async function serveNativeTerminalFontVerb(params: unknown): Promise<unknown> {
  const { fileName, offset } = terminalFontReadParamsSchema.parse(params)
  return readImportedTerminalFontChunk(fileName, offset, BRIDGE_TERMINAL_FONT_CHUNK_BYTES)
}
