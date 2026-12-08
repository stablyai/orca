import fs from 'node:fs'
import path from 'node:path'
import { evaluateFileProtectionPath, type FileProtectionRule } from './file-protection-rules'

const RECURSIVE_ALWAYS_COMMANDS = new Set(['mv', 'tar', 'zip', 'rsync', 'find', 'rg', 'ag', 'ack'])
const RECURSIVE_FLAG_COMMANDS = new Set([
  'rm',
  'cp',
  'chmod',
  'chown',
  'scp',
  'grep',
  'egrep',
  'fgrep'
])
const DESCENDANT_SKIP_DIRS = new Set(['node_modules', '.git'])
const MAX_DESCENDANT_DEPTH = 6
const MAX_DESCENDANT_ENTRIES = 1_500

export function hasRecursiveFlag(
  cmdBase: string,
  tokens: readonly string[],
  cmdIdx: number
): boolean {
  if (RECURSIVE_ALWAYS_COMMANDS.has(cmdBase)) {
    return true
  }
  if (!RECURSIVE_FLAG_COMMANDS.has(cmdBase)) {
    return false
  }
  for (let i = cmdIdx + 1; i < tokens.length; i += 1) {
    const tok = tokens[i]!
    if (tok === '--') {
      break
    }
    if (tok === '--recursive' || tok === '--archive') {
      return true
    }
    if (tok.startsWith('-') && !tok.startsWith('--') && /[rRa]/.test(tok.slice(1))) {
      return true
    }
  }
  return false
}

export function findProtectedDescendantSync(
  dirPath: string,
  activeRules: readonly FileProtectionRule[]
): { target: string; mode: 'soft-scrub' | 'hard'; rule: FileProtectionRule } | null {
  let visited = 0
  const walk = (
    dir: string,
    relPrefix: string,
    depth: number
  ): { target: string; mode: 'soft-scrub' | 'hard'; rule: FileProtectionRule } | null => {
    if (depth > MAX_DESCENDANT_DEPTH || visited >= MAX_DESCENDANT_ENTRIES) {
      return null
    }
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return null
    }
    for (const entry of entries) {
      if (visited >= MAX_DESCENDANT_ENTRIES) {
        return null
      }
      visited += 1
      const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name
      if (entry.isDirectory()) {
        if (!DESCENDANT_SKIP_DIRS.has(entry.name)) {
          const hit = walk(path.join(dir, entry.name), rel, depth + 1)
          if (hit) {
            return hit
          }
        }
        continue
      }
      if (!entry.isFile() && !entry.isSymbolicLink()) {
        continue
      }
      const match = evaluateFileProtectionPath(rel, activeRules)
      if (match && match.mode !== 'allow') {
        return { target: rel, mode: match.mode, rule: match.rule }
      }
    }
    return null
  }
  return walk(dirPath, '', 0)
}
