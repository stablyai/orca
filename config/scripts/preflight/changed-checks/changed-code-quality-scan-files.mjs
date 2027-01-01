import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { parse as parseJsonc } from 'jsonc-parser'

export const REACT_DOCTOR_CONFIG = 'config/oxlint-react-doctor.json'
export const DESIGN_SYSTEM_CONFIG = 'config/oxlint-design-system.json'
const ANY_DISABLE_DIRECTIVE_PATTERN = /(?:oxlint|eslint)-disable/

function isRuleEnabled(severity) {
  const level = Array.isArray(severity) ? severity[0] : severity
  return level !== 'off' && level !== 0
}

const UNDERSTOOD_CONFIG_KEYS = new Set([
  '$schema',
  'plugins',
  'categories',
  'jsPlugins',
  'settings',
  'rules',
  'overrides',
  'ignorePatterns'
])

// Settings such as extends or excludeFiles can turn rules back on, so an unfamiliar config scans every file.
function isUnderstoodConfig(config) {
  const categories = config?.categories ?? {}
  return (
    Object.keys(config ?? {}).every((key) => UNDERSTOOD_CONFIG_KEYS.has(key)) &&
    // Oxlint enables correctness unless the config turns it off.
    Object.values({ correctness: 'warn', ...categories }).every((level) => !isRuleEnabled(level)) &&
    (config?.overrides ?? []).every(
      (override) =>
        Array.isArray(override?.files) &&
        override.rules &&
        Object.keys(override).every((key) => key === 'files' || key === 'rules')
    )
  )
}

// Derive disabled prefixes from config/oxlint-react-doctor.json so filter and config cannot drift.
function readReactDoctorDisabledPrefixes(root) {
  const configPath = path.join(root, REACT_DOCTOR_CONFIG)
  if (!existsSync(configPath)) {
    return []
  }
  const config = parseJsonc(readFileSync(configPath, 'utf8'))
  if (!isUnderstoodConfig(config)) {
    return []
  }
  const enabledRules = Object.entries(config.rules ?? {})
    .filter(([, severity]) => isRuleEnabled(severity))
    .map(([rule]) => rule)
  if (enabledRules.length === 0) {
    return []
  }
  const prefixes = []
  for (const override of config.overrides ?? []) {
    const { files, rules } = override
    // Bail out if any override turns a rule back on for a nested path.
    if (Object.values(rules).some(isRuleEnabled)) {
      return []
    }
    if (!enabledRules.every((rule) => !isRuleEnabled(rules[rule]))) {
      continue
    }
    for (const pattern of files) {
      const match = /^\*\*\/([^/*][^*]*)\/\*\*$/.exec(pattern)
      // Oxlint matches files beside its config relative to that directory, so **/config/** misses them.
      if (match && match[1] !== path.posix.dirname(REACT_DOCTOR_CONFIG)) {
        prefixes.push(`${match[1]}/`)
      }
    }
  }
  return prefixes
}

export function selectReactDoctorFiles(files, { root, sourceByFile } = {}) {
  if (!root) {
    return files
  }
  const disabledPrefixes = readReactDoctorDisabledPrefixes(root)
  if (disabledPrefixes.length === 0) {
    return files
  }
  return files.filter((file) => {
    if (!disabledPrefixes.some((prefix) => file.startsWith(prefix))) {
      return true
    }
    // Keep disabled-directory files that carry a disable directive so unused-directive warnings stay intact.
    const source = sourceByFile?.get(file) ?? readFileSync(path.join(root, file), 'utf8')
    return ANY_DISABLE_DIRECTIVE_PATTERN.test(source)
  })
}

const DESIGN_SYSTEM_RENDERER_TSX = /(?:^|\/)src\/renderer\/.+\.tsx$/s

function isDesignSystemFile(file) {
  return DESIGN_SYSTEM_RENDERER_TSX.test(file) && !file.endsWith('.test.tsx')
}

// Any other config shape scans every file, so a new glob or rule cannot be skipped silently.
function lintsOnlyRendererTsx(config) {
  const [renderer, tests, ...others] = config?.overrides ?? []
  return (
    isUnderstoodConfig(config) &&
    others.length === 0 &&
    !Object.values(config.rules ?? {}).some(isRuleEnabled) &&
    String(renderer?.files) === '**/src/renderer/**/*.tsx' &&
    String(tests?.files) === '**/*.test.tsx' &&
    Object.keys(renderer.rules).every((rule) => !isRuleEnabled(tests.rules[rule])) &&
    !Object.values(tests.rules).some(isRuleEnabled)
  )
}

export function selectDesignSystemFiles(files, { root }) {
  const config = parseJsonc(readFileSync(path.join(root, DESIGN_SYSTEM_CONFIG), 'utf8'))
  return lintsOnlyRendererTsx(config) ? files.filter(isDesignSystemFile) : files
}

export function createFileCache() {
  const buffers = new Map()
  const lines = new Map()
  return {
    buffer(absolutePath) {
      let bytes = buffers.get(absolutePath)
      if (!bytes) {
        bytes = readFileSync(absolutePath)
        buffers.set(absolutePath, bytes)
      }
      return bytes
    },
    lines(absolutePath) {
      let cached = lines.get(absolutePath)
      if (!cached) {
        cached = this.buffer(absolutePath).toString('utf8').split(/\r?\n/)
        lines.set(absolutePath, cached)
      }
      return cached
    }
  }
}

export function readCachedBuffer(absolutePath, fileCache) {
  return fileCache ? fileCache.buffer(absolutePath) : readFileSync(absolutePath)
}

export function readCachedLines(absolutePath, fileCache) {
  return fileCache
    ? fileCache.lines(absolutePath)
    : readFileSync(absolutePath, 'utf8').split(/\r?\n/)
}
