export type RepoIconFolderMode = 'normal' | 'build' | 'buildIcons'

export type RepoIconSize = { width: number; height: number }

export const REPO_ICON_EXTENSIONS: ReadonlySet<string> = new Set([
  'svg',
  'png',
  'ico',
  'jpg',
  'jpeg',
  'webp'
])

const SKIPPED_FOLDERS: ReadonlySet<string> = new Set([
  'node_modules',
  'target',
  'dist',
  'out',
  'coverage',
  'vendor',
  'pods',
  'deriveddata',
  '__pycache__',
  'venv',
  'test',
  'tests',
  '__tests__',
  'fixtures',
  '__fixtures__',
  'e2e',
  'examples'
])

// An `icons` folder inside one of these counts as the folder itself.
const PREFERRED_FOLDERS: ReadonlySet<string> = new Set([
  '',
  'public',
  'static',
  'assets',
  'src/assets',
  'app',
  'src/app',
  'resources',
  'resources/build',
  'src/main/resources/static',
  'src-tauri'
])

const APP_ICON_NAMES: ReadonlySet<string> = new Set([
  'icon',
  'app-icon',
  'app_icon',
  'appicon',
  'apple-touch-icon',
  'android-chrome'
])

const LOGO_NAMES: ReadonlySet<string> = new Set([
  'logo',
  'logo-icon',
  'logo_icon',
  'logomark',
  'logo-mark'
])

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]

// `build/` is skipped except electron-builder's `build/icon.*` and `build/icons/`.
export function repoIconChildFolderMode(
  name: string,
  parentMode: RepoIconFolderMode
): RepoIconFolderMode | null {
  if (name.startsWith('.') || parentMode === 'buildIcons') {
    return null
  }
  const lower = name.toLowerCase()
  if (parentMode === 'build') {
    return lower === 'icons' ? 'buildIcons' : null
  }
  if (lower === 'build') {
    return 'build'
  }
  return SKIPPED_FOLDERS.has(lower) ? null : 'normal'
}

function stripSizeSuffix(name: string): string {
  let stripped = name.endsWith('square') ? name.slice(0, -'square'.length) : name
  let runStart = stripped.length
  while (runStart > 0 && /[0-9x@]/.test(stripped[runStart - 1])) {
    runStart -= 1
  }
  if (/[0-9]/.test(stripped.slice(runStart))) {
    stripped = stripped.slice(0, runStart)
  }
  return stripped.endsWith('-') || stripped.endsWith('_') ? stripped.slice(0, -1) : stripped
}

export function repoIconBaseName(stem: string): string {
  let base = stem.toLowerCase()
  for (;;) {
    const stripped = stripSizeSuffix(base)
    if (stripped.length === base.length) {
      return base
    }
    base = stripped
  }
}

export function repoIconNameScore(
  folder: string,
  stem: string,
  extension: string,
  mode: RepoIconFolderMode
): number | null {
  const folderLower = folder.toLowerCase()
  if (folderLower.endsWith('.appiconset')) {
    return extension === 'png' ? 60 : null
  }
  if (folderLower.startsWith('mipmap')) {
    return stem === 'ic_launcher' ? 60 : null
  }
  const base = repoIconBaseName(stem)
  const named =
    base === 'favicon' ? 100 : APP_ICON_NAMES.has(base) ? 90 : LOGO_NAMES.has(base) ? 70 : null
  if (mode === 'build') {
    return APP_ICON_NAMES.has(base) ? 90 : null
  }
  if (named !== null) {
    return named
  }
  return (base === '' && folderLower === 'icons') || mode === 'buildIcons' ? 60 : null
}

export function repoIconLocationScore(parent: string): number {
  const base = parent === 'icons' ? '' : parent.replace(/\/icons$/, '')
  return PREFERRED_FOLDERS.has(base) ? 20 : 0
}

export function readPngSize(bytes: Uint8Array): RepoIconSize | null {
  if (
    bytes.length < 24 ||
    !PNG_SIGNATURE.every((byte, index) => bytes[index] === byte) ||
    String.fromCharCode(bytes[12], bytes[13], bytes[14], bytes[15]) !== 'IHDR'
  ) {
    return null
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  return { width: view.getUint32(16), height: view.getUint32(20) }
}

export function readIcoDirectorySize(bytes: Uint8Array): RepoIconSize | null {
  if (bytes.length < 6 || bytes[0] !== 0 || bytes[1] !== 0 || bytes[2] !== 1 || bytes[3] !== 0) {
    return null
  }
  const count = bytes[4] | (bytes[5] << 8)
  // A 0 in the directory means 256 px, the largest an ICO entry can declare.
  const side = (byte: number): number => byte || 256
  let largest: RepoIconSize | null = null
  for (let index = 0; index < count; index += 1) {
    const at = 6 + index * 16
    if (at + 2 > bytes.length) {
      break
    }
    const entry = { width: side(bytes[at]), height: side(bytes[at + 1]) }
    if (!largest || entry.width * entry.height >= largest.width * largest.height) {
      largest = entry
    }
  }
  return largest
}

export function repoIconShapeScore(head: Uint8Array, extension: string): number | null {
  if (extension === 'svg') {
    return Buffer.from(head.buffer, head.byteOffset, head.byteLength)
      .toString('latin1')
      .toLowerCase()
      .includes('<svg')
      ? 30
      : null
  }
  const size = readPngSize(head) ?? readIcoDirectorySize(head)
  if (!size) {
    return 10
  }
  const small = Math.min(size.width, size.height)
  const large = Math.max(size.width, size.height)
  if (small === 0 || large > small * 2) {
    return null
  }
  if (large * 100 > small * 115) {
    return -100
  }
  if (small < 64) {
    return 5
  }
  return 30 + Math.floor(Math.min(small, 512) / 64)
}
