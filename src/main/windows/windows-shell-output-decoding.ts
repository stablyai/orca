import { isUtf8 } from 'node:buffer'
import { loadWindowsNativeRegistry } from './windows-native-registry'

// cmd.exe writes its own messages to pipes in the OEM code page; these are the OEM pages TextDecoder supports.
// Western pages (437, 850) have no TextDecoder, so their non-ASCII bytes decode as UTF-8 replacement text.
const OEM_CODE_PAGE_ENCODINGS: Record<string, string> = {
  '866': 'ibm866',
  '874': 'windows-874',
  '932': 'shift_jis',
  '936': 'gbk',
  '949': 'euc-kr',
  '950': 'big5',
  '1258': 'windows-1258'
}

let windowsOemDecoder: TextDecoder | null | undefined

export function textDecoderForOemCodePage(codePage: unknown): TextDecoder | null {
  const encoding = typeof codePage === 'string' ? OEM_CODE_PAGE_ENCODINGS[codePage] : undefined
  return encoding ? new TextDecoder(encoding) : null
}

function readWindowsOemDecoder(): TextDecoder | null {
  if (windowsOemDecoder === undefined) {
    windowsOemDecoder = null
    try {
      const registry = loadWindowsNativeRegistry()
      const codePage = registry.getRegistryKey(
        registry.HK.LM,
        'SYSTEM\\CurrentControlSet\\Control\\Nls\\CodePage'
      )?.OEMCP?.value
      windowsOemDecoder = textDecoderForOemCodePage(codePage)
    } catch {
      // No registry addon (server slots) or no ICU support for the page: decode as UTF-8.
    }
  }
  return windowsOemDecoder
}

// Output cut mid-character by a kill or flush stays UTF-8 rather than turning its whole line into OEM text.
function isUtf8BeforeCutCharacter(bytes: Buffer): boolean {
  for (let length = 1; length <= Math.min(3, bytes.length); length++) {
    const byte = bytes[bytes.length - length]
    if ((byte & 0xc0) !== 0x80) {
      const characterLength = byte >= 0xf0 ? 4 : byte >= 0xe0 ? 3 : byte >= 0xc0 ? 2 : 1
      const cutLength = characterLength > length ? length : 0
      return isUtf8(bytes.subarray(0, bytes.length - cutLength))
    }
  }
  return isUtf8(bytes)
}

/** Decodes each line as UTF-8 when valid, else with `oemDecoder`: one pipe can mix UTF-8 tools and cmd.exe messages. */
function decodeMixedShellOutputLines(bytes: Buffer, oemDecoder: TextDecoder): string {
  const lines: string[] = []
  let lineStart = 0
  for (let index = 0; index <= bytes.length; index++) {
    if (index < bytes.length && bytes[index] !== 0x0a) {
      continue
    }
    const line = bytes.subarray(lineStart, index)
    const utf8 = index === bytes.length ? isUtf8BeforeCutCharacter(line) : isUtf8(line)
    lines.push(utf8 ? line.toString('utf8') : oemDecoder.decode(line))
    lineStart = index + 1
  }
  return lines.join('\n')
}

// Line detection costs far more than one UTF-8 decode, so it covers only the last lines, where a failing command reports.
const MIXED_LINE_DECODE_BYTES = 64 * 1024

/** Start of the trailing whole lines that fit the window, or the end when the last line alone is longer. */
function mixedLineDecodeStart(bytes: Buffer): number {
  if (bytes.length <= MIXED_LINE_DECODE_BYTES) {
    return 0
  }
  const newline = bytes.indexOf(0x0a, bytes.length - MIXED_LINE_DECODE_BYTES - 1)
  return newline === -1 ? bytes.length : newline + 1
}

export function decodeWindowsShellOutput(bytes: Buffer): string {
  // Check UTF-8 first so plain output never loads the registry addon.
  const oemDecoder =
    process.platform === 'win32' && !isUtf8BeforeCutCharacter(bytes)
      ? readWindowsOemDecoder()
      : null
  if (!oemDecoder) {
    return bytes.toString('utf8')
  }
  const start = mixedLineDecodeStart(bytes)
  return (
    bytes.toString('utf8', 0, start) +
    decodeMixedShellOutputLines(bytes.subarray(start), oemDecoder)
  )
}

/** Decodes output kept from the end of a stream, dropping the rest of a UTF-8 character the cut split. */
export function decodeShellOutputTail(
  bytes: Buffer,
  truncated: boolean,
  decode: (bytes: Buffer) => string = decodeWindowsShellOutput
): string {
  let start = 0
  // Otherwise the cut line would fail UTF-8 and decode as OEM.
  while (truncated && start < 3 && (bytes[start] & 0xc0) === 0x80) {
    start++
  }
  return decode(bytes.subarray(start))
}
