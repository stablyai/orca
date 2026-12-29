import * as DocumentPicker from 'expo-document-picker'
import { Directory, File, Paths } from 'expo-file-system'
import { encodeBase64 } from '../../mobile-web-shell/bridge/screencast/bridge-screencast-encoder'
import { saveImportedTerminalFontChoice } from '../../storage/preferences'
import {
  hasFontFileSignature,
  IMPORTED_TERMINAL_FONT_FILE_NAME_PATTERN,
  importedTerminalFontExtension,
  importedTerminalFontFromBase64,
  type ImportedTerminalFont,
  type ImportedTerminalFontChoice
} from '../../terminal/fonts/imported-terminal-font'

export const TERMINAL_FONT_IMPORT_SUPPORTED = true

const FONT_DIRECTORY_NAME = 'terminal-fonts'

// Why a ceiling: the whole file crosses into every terminal document that draws it.
export const MAX_IMPORTED_TERMINAL_FONT_BYTES = 10 * 1024 * 1024

export type TerminalFontImportResult =
  | { status: 'imported'; font: ImportedTerminalFontChoice }
  | { status: 'canceled' }
  | { status: 'unsupported' }
  | { status: 'too-large' }

function fontDirectory(): Directory {
  return new Directory(Paths.document, FONT_DIRECTORY_NAME)
}

async function readImportedTerminalFont(
  choice: ImportedTerminalFontChoice
): Promise<ImportedTerminalFont | null> {
  try {
    const file = new File(fontDirectory(), choice.fileName)
    return file.exists ? importedTerminalFontFromBase64(choice.fileName, await file.base64()) : null
  } catch {
    return null
  }
}

/** Reads the stored file for a terminal; null when it is gone, so the terminal keeps its picked font. */
export function useImportedTerminalFontReader(): (
  choice: ImportedTerminalFontChoice
) => Promise<ImportedTerminalFont | null> {
  return readImportedTerminalFont
}

/** One range of a stored font for `native.font.read`, base64 for the wire. */
export async function readImportedTerminalFontChunk(
  fileName: string,
  offset: number,
  length: number
): Promise<{ size: number; base64: string }> {
  if (!IMPORTED_TERMINAL_FONT_FILE_NAME_PATTERN.test(fileName)) {
    throw new Error('not a terminal font this app stored')
  }
  const handle = new File(fontDirectory(), fileName).open()
  try {
    const size = handle.size ?? 0
    handle.offset = Math.min(offset, size)
    const bytes =
      offset < size ? await handle.readBytes(Math.min(length, size - offset)) : new Uint8Array()
    return { size, base64: encodeBase64(bytes) }
  } finally {
    handle.close()
  }
}

async function stagedFileIsFont(file: File): Promise<boolean> {
  const handle = file.open()
  try {
    return hasFontFileSignature(await handle.readBytes(Math.min(4, handle.size ?? 0)))
  } finally {
    handle.close()
  }
}

// Why one at a time: a reset landing between an import's copy and its save deletes the file the save then names.
let lastFontStoreChange: Promise<unknown> = Promise.resolve()

function afterOtherFontStoreChanges<T>(change: () => Promise<T>): Promise<T> {
  const done = lastFontStoreChange.then(change, change)
  lastFontStoreChange = done.catch(() => {})
  return done
}

export async function importTerminalFontFile(): Promise<TerminalFontImportResult> {
  const picked = await DocumentPicker.getDocumentAsync({
    type: '*/*',
    multiple: false,
    copyToCacheDirectory: true
  })
  const asset = picked.canceled ? null : picked.assets[0]
  if (!asset) {
    return { status: 'canceled' }
  }
  // The picker stays outside the queue: it can sit open while a reset runs.
  return afterOtherFontStoreChanges(() => storePickedFontFile(asset))
}

async function storePickedFontFile(
  asset: DocumentPicker.DocumentPickerAsset
): Promise<TerminalFontImportResult> {
  const staged = new File(asset.uri)
  try {
    const extension = importedTerminalFontExtension(asset.name)
    if (!extension || !(await stagedFileIsFont(staged))) {
      return { status: 'unsupported' }
    }
    if ((asset.size ?? staged.size) > MAX_IMPORTED_TERMINAL_FONT_BYTES) {
      return { status: 'too-large' }
    }
    const directory = fontDirectory()
    directory.create({ intermediates: true, idempotent: true })
    // Why a fresh name: a terminal may still be loading the previous file when this one lands.
    const fileName = `font-${Date.now()}.${extension}`
    await staged.copy(new File(directory, fileName))
    const font = { name: asset.name.replace(/\.[^.]+$/, ''), fileName }
    await saveImportedTerminalFontChoice(font)
    deleteFontFilesExcept(fileName)
    return { status: 'imported', font }
  } finally {
    try {
      staged.delete()
    } catch {}
  }
}

export function clearImportedTerminalFont(): Promise<void> {
  return afterOtherFontStoreChanges(async () => {
    await saveImportedTerminalFontChoice(null)
    deleteFontFilesExcept(null)
  })
}

function deleteFontFilesExcept(keep: string | null) {
  try {
    for (const entry of fontDirectory().list()) {
      if (entry instanceof File && entry.name !== keep) {
        entry.delete()
      }
    }
  } catch {}
}
