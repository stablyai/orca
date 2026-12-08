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
const MAX_DESCENDANT_DEPTH = 6
const MAX_DESCENDANT_ENTRIES = 1_500

export type DescendantScanResult =
  | { status: 'clean' }
  | { status: 'hit'; target: string; mode: 'soft-scrub' | 'hard'; rule: FileProtectionRule }
  | { status: 'incomplete'; reason: string }

export function computeDescendantRelPrefix(
  dirPath: string,
  cwd: string | undefined,
  rawOperand: string
): string {
  if (cwd) {
    const rel = path.relative(path.resolve(cwd), path.resolve(dirPath)).replace(/\\/g, '/')
    if (rel === '' || rel === '.') {
      return ''
    }
    if (!rel.startsWith('..') && !path.isAbsolute(rel)) {
      return rel.replace(/\/+$/, '')
    }
  }
  return rawOperand.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '')
}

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
  activeRules: readonly FileProtectionRule[],
  initialRelPrefix = ''
): DescendantScanResult {
  let visited = 0
  const walk = (dir: string, relPrefix: string, depth: number): DescendantScanResult => {
    if (depth > MAX_DESCENDANT_DEPTH) {
      return { status: 'incomplete', reason: 'exceeds directory depth limit' }
    }
    if (visited >= MAX_DESCENDANT_ENTRIES) {
      return { status: 'incomplete', reason: 'exceeds directory entry limit' }
    }
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return { status: 'incomplete', reason: 'directory could not be read' }
    }
    for (const entry of entries) {
      if (visited >= MAX_DESCENDANT_ENTRIES) {
        return { status: 'incomplete', reason: 'exceeds directory entry limit' }
      }
      visited += 1
      const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name
      if (entry.isDirectory()) {
        const sub = walk(path.join(dir, entry.name), rel, depth + 1)
        if (sub.status !== 'clean') {
          return sub
        }
        continue
      }
      if (!entry.isFile() && !entry.isSymbolicLink()) {
        continue
      }
      const match = evaluateFileProtectionPath(rel, activeRules)
      if (match && match.mode !== 'allow') {
        return { status: 'hit', target: rel, mode: match.mode, rule: match.rule }
      }
    }
    return { status: 'clean' }
  }
  return walk(dirPath, initialRelPrefix.replace(/\\/g, '/').replace(/^\/+|\/+$/g, ''), 0)
}

export type DirectoryInspectionBlock = {
  mode: 'soft-scrub' | 'hard'
  rule: FileProtectionRule
  target: string
  reason: string
}

export function inspectDirectoryOperandSync(args: {
  rawTarget: string
  cwd: string | undefined
  activeRules: readonly FileProtectionRule[]
  fallbackRule: FileProtectionRule
  verb: string
  allowMissing?: boolean
}): DirectoryInspectionBlock | null {
  const { rawTarget, cwd, activeRules, fallbackRule, verb, allowMissing = false } = args
  const fallbackMode: 'soft-scrub' | 'hard' = fallbackRule.mode === 'hard' ? 'hard' : 'soft-scrub'
  if (!path.isAbsolute(rawTarget) && !cwd) {
    return {
      mode: fallbackMode,
      rule: fallbackRule,
      target: rawTarget,
      reason: `Blocked by Orca File Protection: ${verb} "${rawTarget}" cannot be verified because working directory is unknown.`
    }
  }
  const resolved = path.isAbsolute(rawTarget)
    ? path.resolve(rawTarget)
    : path.resolve(cwd!, rawTarget)
  const relPrefix = computeDescendantRelPrefix(resolved, cwd, rawTarget)
  const checkProtectedPath = (candidate: string): DirectoryInspectionBlock | null => {
    const fileMatch = evaluateFileProtectionPath(candidate, activeRules)
    if (fileMatch && fileMatch.mode !== 'allow') {
      return {
        mode: fileMatch.mode,
        rule: fileMatch.rule,
        target: candidate,
        reason: `Blocked by Orca File Protection (${fileMatch.mode}, rule "${fileMatch.rule.pattern}"): ${verb} "${rawTarget}" would touch protected file "${candidate}".`
      }
    }
    return null
  }
  let st: fs.Stats
  try {
    st = fs.statSync(resolved)
  } catch (error) {
    if (allowMissing && (error as NodeJS.ErrnoException | null)?.code === 'ENOENT') {
      return checkProtectedPath(relPrefix || rawTarget)
    }
    return {
      mode: fallbackMode,
      rule: fallbackRule,
      target: rawTarget,
      reason: `Blocked by Orca File Protection: ${verb} "${rawTarget}" could not be inspected.`
    }
  }
  if (!st.isDirectory()) {
    return checkProtectedPath(relPrefix || rawTarget)
  }
  const scan = findProtectedDescendantSync(resolved, activeRules, relPrefix)
  if (scan.status === 'hit') {
    return {
      mode: scan.mode,
      rule: scan.rule,
      target: scan.target,
      reason: `Blocked by Orca File Protection (${scan.mode}, rule "${scan.rule.pattern}"): ${verb} "${rawTarget}" would touch protected file "${scan.target}".`
    }
  }
  if (scan.status === 'incomplete') {
    return {
      mode: fallbackMode,
      rule: fallbackRule,
      target: rawTarget,
      reason: `Blocked by Orca File Protection: ${verb} "${rawTarget}" could not verify all descendants (${scan.reason}).`
    }
  }
  return null
}
