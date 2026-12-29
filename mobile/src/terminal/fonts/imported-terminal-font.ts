// Storage-free so the terminal document and the bridge verb table can validate what they are sent.

/** Mirrored to the page, which reads the choice and fetches the file over `native.font.read`. */
export const IMPORTED_TERMINAL_FONT_KEY = 'orca:terminalFont'

export const IMPORTED_TERMINAL_FONT_MIME_BY_EXTENSION: Readonly<Record<string, string>> = {
  ttf: 'font/ttf',
  otf: 'font/otf',
  woff: 'font/woff',
  woff2: 'font/woff2'
}

/** Only names this app writes, so a page cannot ask the shell for any other file. */
export const IMPORTED_TERMINAL_FONT_FILE_NAME_PATTERN = /^font-\d+\.(ttf|otf|woff|woff2)$/

/** The imported font as stored: the name the user picked and the copy this app owns. */
export type ImportedTerminalFontChoice = { name: string; fileName: string }

/** The imported font as a terminal draws it: a `data:` URL, keyed by its file so a repeat is free. */
export type ImportedTerminalFont = { id: string; source: string }

const FONT_SOURCE_PATTERN = /^data:font\/(ttf|otf|woff2?);base64,[A-Za-z0-9+/]+=*$/

export function importedTerminalFontExtension(name: string): string | null {
  const extension = name.split('.').pop()?.toLowerCase() ?? ''
  // Not Object.hasOwn: the native document still targets Chrome 74 WebViews.
  return Object.keys(IMPORTED_TERMINAL_FONT_MIME_BY_EXTENSION).includes(extension)
    ? extension
    : null
}

const FONT_FILE_SIGNATURES = ['\x00\x01\x00\x00', 'true', 'OTTO', 'wOFF', 'wOF2']

/** Whether a file opens like a font; the extension alone lets any renamed file through. */
export function hasFontFileSignature(head: Uint8Array): boolean {
  return FONT_FILE_SIGNATURES.includes(String.fromCharCode(...head.slice(0, 4)))
}

export function parseImportedTerminalFontChoice(
  raw: string | null
): ImportedTerminalFontChoice | null {
  if (raw === null) {
    return null
  }
  try {
    const parsed: unknown = JSON.parse(raw)
    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      'name' in parsed &&
      'fileName' in parsed &&
      typeof parsed.name === 'string' &&
      typeof parsed.fileName === 'string' &&
      IMPORTED_TERMINAL_FONT_FILE_NAME_PATTERN.test(parsed.fileName)
    ) {
      return { name: parsed.name, fileName: parsed.fileName }
    }
  } catch {}
  return null
}

/** A font file's base64 as the `data:` URL a `FontFace` loads, or null for a file type this app does not import. */
export function importedTerminalFontFromBase64(
  fileName: string,
  base64: string
): ImportedTerminalFont | null {
  const extension = importedTerminalFontExtension(fileName)
  return extension && base64 !== ''
    ? {
        id: fileName,
        source: `data:${IMPORTED_TERMINAL_FONT_MIME_BY_EXTENSION[extension]};base64,${base64}`
      }
    : null
}

/** What a terminal document accepts from its host; the source goes into a CSS `url()`. */
export function readImportedTerminalFont(value: unknown): ImportedTerminalFont | null {
  if (
    typeof value === 'object' &&
    value !== null &&
    'id' in value &&
    'source' in value &&
    typeof value.id === 'string' &&
    typeof value.source === 'string' &&
    FONT_SOURCE_PATTERN.test(value.source)
  ) {
    return { id: value.id, source: value.source }
  }
  return null
}
