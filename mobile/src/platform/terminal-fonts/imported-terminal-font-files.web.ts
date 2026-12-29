import { useMemo } from 'react'
import { BRIDGE_TERMINAL_FONT_CHUNK_BYTES } from '../../mobile-web-shell/bridge/native-capabilities/bridge-native-verbs'
import {
  useNativeVerbs,
  type NativeVerbs
} from '../../mobile-web-shell/bridge/native-capabilities/use-native-verbs'
import { saveImportedTerminalFontChoice } from '../../storage/preferences'
import {
  importedTerminalFontFromBase64,
  type ImportedTerminalFont,
  type ImportedTerminalFontChoice
} from '../../terminal/fonts/imported-terminal-font'
import type { TerminalFontImportResult } from './imported-terminal-font-files'

// The phone app's own Settings picks and stores the file; a page only draws with it.
export const TERMINAL_FONT_IMPORT_SUPPORTED = false

export const MAX_IMPORTED_TERMINAL_FONT_BYTES = 0

export async function importTerminalFontFile(): Promise<TerminalFontImportResult> {
  return { status: 'unsupported' }
}

// The stored file stays until the phone app's next import; the choice is what a terminal follows.
export async function clearImportedTerminalFont(): Promise<void> {
  await saveImportedTerminalFontChoice(null)
}

/** The whole file as one `data:` URL; each chunk is a multiple of three bytes, so the base64 joins. */
async function readThroughShell(
  verbs: NativeVerbs,
  choice: ImportedTerminalFontChoice
): Promise<ImportedTerminalFont | null> {
  const parts: string[] = []
  let offset = 0
  let size = 1
  while (offset < size) {
    const chunk = await verbs.readTerminalFont(choice.fileName, offset)
    size = chunk.size
    if (chunk.base64.length === 0) {
      break
    }
    parts.push(chunk.base64)
    offset += BRIDGE_TERMINAL_FONT_CHUNK_BYTES
  }
  return importedTerminalFontFromBase64(choice.fileName, parts.join(''))
}

/** Web sibling: the file comes through the shell; an older shell has no such verb and the terminal keeps its picked font. */
export function useImportedTerminalFontReader(): (
  choice: ImportedTerminalFontChoice
) => Promise<ImportedTerminalFont | null> {
  const verbs = useNativeVerbs()
  return useMemo(
    () => async (choice) => (verbs.canReadTerminalFont ? readThroughShell(verbs, choice) : null),
    [verbs]
  )
}
