import { runProcess } from '@orca/process-host'
import { windowsPowerShellPath } from '@orca/process-host/windows-system-binary'

let cachedFonts: string[] | null = null
let fontsPromise: Promise<string[]> | null = null
const SYSTEM_FONT_LIST_TIMEOUT_MS = 15_000
// Large macOS font catalogs need more time in system_profiler.
const MAC_SYSTEM_FONT_LIST_TIMEOUT_MS = 45_000
const MAC_APPKIT_FONT_LIST_TIMEOUT_MS = 5_000
const MAC_APPKIT_FONT_FAMILIES_SCRIPT =
  'ObjC.import("AppKit"); JSON.stringify(ObjC.deepUnwrap($.NSFontManager.sharedFontManager.availableFontFamilies))'

/** Empty when the OS list is unreadable; the renderer then shows its curated fonts and says so. */
export async function listSystemFontFamilies(): Promise<string[]> {
  if (cachedFonts) {
    return cachedFonts
  }
  if (fontsPromise) {
    return fontsPromise
  }

  fontsPromise = loadSystemFontFamilies()
    .then((fonts) => {
      // Only cache non-empty lists so transient OS tool failures can recover on a later Settings open.
      if (fonts.length > 0) {
        cachedFonts = fonts
      }
      return fonts
    })
    .catch((error: unknown) => {
      console.warn('[system-fonts] failed to list installed fonts:', error)
      return []
    })
    .finally(() => {
      fontsPromise = null
    })

  return fontsPromise
}

function loadSystemFontFamilies(): Promise<string[]> {
  if (process.platform === 'darwin') {
    return listMacFonts()
  }
  if (process.platform === 'win32') {
    return listWindowsFonts()
  }
  return listLinuxFonts()
}

async function listMacFonts(): Promise<string[]> {
  try {
    // Why AppKit first: it answers in a fraction of a second, while system_profiler reports on every font file and takes seconds.
    const output = await execFileText(
      '/usr/bin/osascript',
      ['-l', 'JavaScript', '-e', MAC_APPKIT_FONT_FAMILIES_SCRIPT],
      8 * 1024 * 1024,
      MAC_APPKIT_FONT_LIST_TIMEOUT_MS
    )
    const parsed: unknown = JSON.parse(output)
    const families =
      Array.isArray(parsed) &&
      parsed.every((family): family is string => typeof family === 'string')
        ? uniqueSorted(parsed)
        : []
    if (families.length > 0) {
      return families
    }
  } catch (error) {
    console.warn('[system-fonts] failed to list installed fonts with AppKit:', error)
  }

  return execFileText(
    'system_profiler',
    ['SPFontsDataType', '-json'],
    32 * 1024 * 1024,
    MAC_SYSTEM_FONT_LIST_TIMEOUT_MS
  ).then((output) => {
    const parsed = JSON.parse(output) as {
      SPFontsDataType?: {
        typefaces?: {
          family?: string
        }[]
      }[]
    }

    return uniqueSorted(
      (parsed.SPFontsDataType ?? []).flatMap((font) =>
        (font.typefaces ?? []).map((typeface) => typeface.family)
      )
    )
  })
}

function listLinuxFonts(): Promise<string[]> {
  return execFileText('fc-list', [':', 'family'], 8 * 1024 * 1024).then((output) =>
    uniqueSorted(parseFcListFamilies(output))
  )
}

/** Family names from `fc-list : family`, which backslash-escapes `\`, `-`, `:` and `,` in names. */
export function parseFcListFamilies(output: string): string[] {
  return output
    .split('\n')
    .flatMap((line) => line.match(/(?:\\.|[^,\\])+/g) ?? [])
    .map((name) => name.replace(/\\(.)/g, '$1').trim())
    .filter(Boolean)
}

function listWindowsFonts(): Promise<string[]> {
  // Pin UTF-8 before output; PowerShell 5.1 otherwise uses the OEM code page.
  const script = `
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName System.Drawing
$fonts = New-Object System.Drawing.Text.InstalledFontCollection
$fonts.Families | ForEach-Object { $_.Name }
`

  return execFileText(
    windowsPowerShellPath(),
    ['-NoProfile', '-NonInteractive', '-Command', script],
    8 * 1024 * 1024
  ).then((output) =>
    uniqueSorted(
      output
        .split('\n')
        .map((name) => name.trim())
        .filter(Boolean)
    )
  )
}

async function execFileText(
  command: string,
  args: string[],
  maxBuffer: number,
  timeoutMs = SYSTEM_FONT_LIST_TIMEOUT_MS
): Promise<string> {
  // A stuck OS font tool must not leave settings IPC pending forever.
  const result = await runProcess({
    program: command,
    args,
    timeoutMs,
    maxOutputBytes: maxBuffer
  })
  if (result.timedOut) {
    throw new Error(`Timed out listing system fonts with ${command}`)
  }
  if (result.code !== 0) {
    throw new Error(`Failed to list system fonts with ${command}`)
  }
  return result.stdout
}

function uniqueSorted(values: (string | undefined)[]): string[] {
  return Array.from(
    new Set(
      values
        .map((value) => value?.trim() ?? '')
        .filter((value) => value.length > 0 && !value.startsWith('.'))
    )
  ).sort((a, b) => a.localeCompare(b))
}
