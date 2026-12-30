import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { parse as parseJsonc } from 'jsonc-parser'

export const REACT_DOCTOR_CONFIG = 'config/oxlint-react-doctor.json'
const ANY_DISABLE_DIRECTIVE_PATTERN = /(?:oxlint|eslint)-disable/

function isRuleEnabled(severity) {
  const level = Array.isArray(severity) ? severity[0] : severity
  return level !== 'off' && level !== 0
}

// Derive disabled prefixes from config/oxlint-react-doctor.json so filter and config cannot drift.
function readReactDoctorDisabledPrefixes(root) {
  const configPath = path.join(root, REACT_DOCTOR_CONFIG)
  if (!existsSync(configPath)) {
    return []
  }
  const config = parseJsonc(readFileSync(configPath, 'utf8'))
  const enabledRules = Object.entries(config?.rules ?? {})
    .filter(([, severity]) => isRuleEnabled(severity))
    .map(([rule]) => rule)
  if (enabledRules.length === 0) {
    return []
  }
  const prefixes = []
  for (const override of config.overrides ?? []) {
    const rules = override?.rules ?? {}
    // Bail out if any override turns a rule back on for a nested path.
    if (Object.values(rules).some(isRuleEnabled)) {
      return []
    }
    if (!enabledRules.every((rule) => !isRuleEnabled(rules[rule]))) {
      continue
    }
    for (const pattern of override.files ?? []) {
      const match = /^\*\*\/([^/*][^*]*)\/\*\*$/.exec(pattern)
      if (match) {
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

const DESIGN_SYSTEM_RENDERER_TSX = /(?:^|\/)src\/renderer\/.+\.tsx$/

export function isDesignSystemFile(file) {
  return DESIGN_SYSTEM_RENDERER_TSX.test(file) && !file.endsWith('.test.tsx')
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
