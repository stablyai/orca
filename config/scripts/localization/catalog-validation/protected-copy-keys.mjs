// Generates the translation keys no plugin language pack may replace, from markers in source.
// Usage: node config/scripts/localization/catalog-validation/protected-copy-keys.mjs [--fix]
import fs from 'node:fs/promises'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { pathToFileURL } from 'node:url'

import { collectSourceFiles, LOCALIZATION_SOURCE_ROOTS } from './verify-localization-catalog.mjs'
import { collectKeyLiterals } from '../source-extraction/verify-localization-extraction.mjs'

export const PROTECTED_COPY_KEYS_PATH = path.join(
  'src',
  'shared',
  'plugins',
  'languages',
  'protected-copy-keys.json'
)
const EN_CATALOG_PATH = path.join('src', 'renderer', 'src', 'i18n', 'locales', 'en.json')
const SYNC_COMMAND = 'pnpm run sync:localization-protected-copy'

const SECURITY_SURFACE_RE =
  /surface=["']security["']|surface:\s*["']security["']|<SecuritySurface\b/
const DESTRUCTIVE_CONTROL_RE = /variant=["']destructive["']|variant:\s*["']destructive["']/
const CONFIRMATION_DIALOG_RE = /<(?:Alert)?Dialog(?:Content|Footer)\b/
const NATIVE_MESSAGE_BOX_RE = /\bshowMessageBox(?:Sync)?\(/
const PROTECTED_COPY_PRAGMA_RE = /^\s*\/\/ @protected-copy\b/m
const PROTECTED_COPY_FILE_SCOPE_RE = /^\s*\/\/ @protected-copy scope=file\s*$/m
const RELATIVE_IMPORT_RE = /(?:^|\n)\s*(?:import|export)\s[^'"]*?from\s+['"](\.\/[^'"]+)['"]/g
const PLURAL_SUFFIX_RE = /_(?:zero|one|two|few|many|other)$/
const RESOLVE_EXTENSIONS = ['', '.ts', '.tsx', '/index.ts', '/index.tsx']
const PERMISSION_PILL_DIR = path.join(
  'src',
  'renderer',
  'src',
  'components',
  'native-chat',
  'session',
  'options',
  'controls'
)

// Why written out rather than read from the manifest: a refactor that hides a key from the source
// scan (a computed key) also drops it from the regenerated manifest, so only a hand-kept pin fails.
export const PINNED_PROTECTED_COPY = [
  {
    // The pill says what the running agent may do, so a language pack must not reword it.
    files: [
      path.join(PERMISSION_PILL_DIR, 'NativeChatPermissionModePicker.tsx'),
      path.join('src/renderer/src/lib/agent-session/options/native-chat-permission-mode-labels.ts')
    ],
    keys: [
      'components.native-chat.composer.permissionAcceptEdits',
      'components.native-chat.composer.permissionAcceptEditsAntigravityDescription',
      'components.native-chat.composer.permissionAcceptEditsDescription',
      'components.native-chat.composer.permissionAgentSettings',
      'components.native-chat.composer.permissionAgentSettingsUnnamedHint',
      'components.native-chat.composer.permissionAgentSettingsUsedHint',
      'components.native-chat.composer.permissionAppliesNextMessage',
      'components.native-chat.composer.permissionAsk',
      'components.native-chat.composer.permissionAskDescription',
      'components.native-chat.composer.permissionAskMiniMaxDescription',
      'components.native-chat.composer.permissionAskSharedDescription',
      'components.native-chat.composer.permissionAuto',
      'components.native-chat.composer.permissionAutoDescription',
      'components.native-chat.composer.permissionDontAsk',
      'components.native-chat.composer.permissionDontAskDescription',
      'components.native-chat.composer.permissionDontAskSharedDescription',
      'components.native-chat.composer.permissionFromAgentSettings',
      'components.native-chat.composer.permissionFullAccess',
      'components.native-chat.composer.permissionFullAccessCodexDescription',
      'components.native-chat.composer.permissionFullAccessDescription',
      'components.native-chat.composer.permissionFullAccessSharedDescription',
      'components.native-chat.composer.permissions',
      'components.native-chat.composer.pillAccessibleName',
      'components.native-chat.composer.planMode'
    ]
  }
]

/** Why a file's strings are protected, or null. */
export function protectedCopyMarker(sourceText) {
  if (SECURITY_SURFACE_RE.test(sourceText)) {
    return 'security surface'
  }
  if (CONFIRMATION_DIALOG_RE.test(sourceText) && DESTRUCTIVE_CONTROL_RE.test(sourceText)) {
    return 'destructive confirmation'
  }
  if (NATIVE_MESSAGE_BOX_RE.test(sourceText)) {
    return 'native message box'
  }
  return PROTECTED_COPY_PRAGMA_RE.test(sourceText) ? 'pragma' : null
}

function flattenCatalog(value, prefix = '', paths = new Set()) {
  for (const [key, child] of Object.entries(value)) {
    const childPath = prefix ? `${prefix}.${key}` : key
    paths.add(childPath)
    if (typeof child === 'object' && child !== null) {
      flattenCatalog(child, childPath, paths)
    }
  }
  return paths
}

// Why leaves only: flattenCatalog also yields namespace nodes, so a quoted namespace in a pinned
// file's comment would look like an unpinned key.
function flattenTranslationLeaves(value, prefix = '', leaves = new Set()) {
  for (const [key, child] of Object.entries(value)) {
    const childPath = prefix ? `${prefix}.${key}` : key
    if (typeof child === 'string') {
      leaves.add(childPath)
    } else if (typeof child === 'object' && child !== null) {
      flattenTranslationLeaves(child, childPath, leaves)
    }
  }
  return leaves
}

// Why same-directory only: a dialog's copy module and split-out footer sit beside it; deeper
// imports reach shared chrome that carries no trust meaning.
function siblingImports(filePath, sourceText) {
  const imports = []
  for (const match of sourceText.matchAll(RELATIVE_IMPORT_RE)) {
    const base = path.resolve(path.dirname(filePath), match[1])
    const resolved = RESOLVE_EXTENSIONS.map((extension) => base + extension).find(
      (candidate) => existsSync(candidate) && !candidate.endsWith('.json')
    )
    if (resolved && path.dirname(resolved) === path.dirname(filePath)) {
      imports.push(resolved)
    }
  }
  return imports
}

/** Keys and dynamic key prefixes referenced by marked files and their sibling imports. */
export function collectProtectedCopyKeys(sources, englishPaths) {
  const marked = [...sources.keys()].filter((file) => {
    const text = sources.get(file)
    return text !== null && protectedCopyMarker(text)
  })
  const files = new Set(marked)
  for (const file of marked) {
    if (PROTECTED_COPY_FILE_SCOPE_RE.test(sources.get(file))) {
      continue
    }
    for (const imported of siblingImports(file, sources.get(file))) {
      if (sources.has(imported)) {
        files.add(imported)
      }
    }
  }
  const evidence = { literals: new Set(), dynamicPrefixes: new Set() }
  for (const file of files) {
    collectKeyLiterals(sourceTextFor(sources, file), evidence)
  }
  const keys = new Set()
  for (const literal of evidence.literals) {
    const key = literal.replace(PLURAL_SUFFIX_RE, '')
    if (englishPaths.has(key) || englishPaths.has(`${key}_other`)) {
      keys.add(key)
    }
  }
  // Why two segments: a bare `auto.` head would protect the whole catalog.
  const prefixes = [...evidence.dynamicPrefixes].filter((prefix) => {
    const segments = prefix.split('.').filter(Boolean)
    return segments.length >= 2 && [...englishPaths].some((key) => key.startsWith(prefix))
  })
  return { keys: [...keys].sort(), prefixes: [...new Set(prefixes)].sort() }
}

/** Pinned keys the manifest lost, and keys a pinned file renders that are not pinned yet. */
export function findPinViolations(sources, englishLeaves, generated, root) {
  const violations = []
  for (const pin of PINNED_PROTECTED_COPY) {
    for (const key of pin.keys) {
      if (
        !generated.keys.includes(key) &&
        !generated.prefixes.some((prefix) => key.startsWith(prefix))
      ) {
        violations.push(`pinned key ${key} is no longer protected; keep it a literal t() key`)
      }
    }
    const evidence = { literals: new Set(), dynamicPrefixes: new Set() }
    for (const file of pin.files) {
      const sourceText = sourceTextFor(sources, path.join(root, file))
      // Why fail: a moved pinned file would otherwise be scanned as empty and never flag a new key.
      if (sourceText === undefined) {
        violations.push(`pinned file ${file} not found; update its path in PINNED_PROTECTED_COPY`)
        continue
      }
      collectKeyLiterals(sourceText, evidence)
    }
    for (const literal of evidence.literals) {
      const key = literal.replace(PLURAL_SUFFIX_RE, '')
      const isTranslationKey = englishLeaves.has(key) || englishLeaves.has(`${key}_other`)
      if (isTranslationKey && !pin.keys.includes(key)) {
        violations.push(`${key} is rendered by ${pin.files.join(', ')} but not pinned`)
      }
    }
  }
  return [...new Set(violations)].sort()
}

// Keep unmarked paths eligible for sibling imports and pins without retaining all their text.
export function recordProtectedCopySource(sources, file, text) {
  sources.set(file, protectedCopyMarker(text) ? text : null)
}

function sourceTextFor(sources, file) {
  const text = sources.get(file)
  return text === null ? readFileSync(file, 'utf8') : text
}

async function readSources(root) {
  const sources = new Map()
  for (const sourceRoot of LOCALIZATION_SOURCE_ROOTS) {
    for (const file of await collectSourceFiles(root, path.join(root, sourceRoot))) {
      recordProtectedCopySource(sources, file, readFileSync(file, 'utf8'))
    }
  }
  return sources
}

export async function main(root = process.cwd(), args = process.argv.slice(2), sharedSources) {
  const english = JSON.parse(await fs.readFile(path.join(root, EN_CATALOG_PATH), 'utf8'))
  const englishPaths = flattenCatalog(english)
  const sources = sharedSources ?? (await readSources(root))
  const generated = collectProtectedCopyKeys(sources, englishPaths)
  const expected = `${JSON.stringify(generated, null, 2)}\n`
  const outputPath = path.join(root, PROTECTED_COPY_KEYS_PATH)
  const pinViolations = findPinViolations(
    sources,
    flattenTranslationLeaves(english),
    generated,
    root
  )
  if (pinViolations.length > 0) {
    console.error(
      `Protected copy pins in config/scripts/localization/catalog-validation/protected-copy-keys.mjs do not match source:\n${pinViolations.map((line) => `  ${line}`).join('\n')}`
    )
    return 1
  }
  if (args.includes('--fix')) {
    await fs.writeFile(outputPath, expected)
    console.log(`Wrote ${generated.keys.length} protected copy keys to ${PROTECTED_COPY_KEYS_PATH}`)
    return 0
  }
  const current = await fs.readFile(outputPath, 'utf8').catch(() => '')
  if (current !== expected) {
    console.error(
      `${PROTECTED_COPY_KEYS_PATH} is stale: security dialogs, destructive confirmations, or @protected-copy files changed their translation keys. Run \`${SYNC_COMMAND}\`.`
    )
    return 1
  }
  return 0
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(await main())
}
