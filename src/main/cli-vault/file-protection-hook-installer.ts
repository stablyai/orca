/**
 * Installs and refreshes the standalone Orca File Protection `PreToolUse` guard hook so Mode 1
 * (`Soft + Scrub`) blocks direct AI reads/greps/cat of protected files across ALL sessions
 * (Antigravity Native Chat, Terminal PTY, Subagents, and CLI) without requiring `ORCA_PANE_KEY`.
 */
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { DEFAULT_FILE_PROTECTION_RULES } from '../../shared/agent-secrets/file-protection-rules'
import { getAntigravityHookConfigPath } from '../antigravity/hook-command'
import { getSharedManagedScriptPath } from '../agent-hooks/installation/scripts/managed-hook-script-path'

const GUARD_SCRIPT_NAME = 'orca-file-protection-guard.mjs'
const ANTIGRAVITY_HOOK_BUNDLE_KEY = 'orca-file-protection'

export function getFileProtectionGuardScriptPath(): string {
  return getSharedManagedScriptPath(GUARD_SCRIPT_NAME)
}

export function buildFileProtectionGuardScript(settingsPath: string): string {
  const defaultRulesJson = JSON.stringify(DEFAULT_FILE_PROTECTION_RULES)
  const settingsPathJson = JSON.stringify(settingsPath)
  return `#!/usr/bin/env node
import fs from 'node:fs'

const SETTINGS_PATH = ${settingsPathJson}
const DEFAULT_RULES = ${defaultRulesJson}
const AGENT = process.argv[2] || 'antigravity'

const FILE_TOOLS = new Set('read read_file view_file edit edit_file multiedit write write_file create_file delete_file remove_file move_file rename_file copy_file patch_file apply_patch notebookedit grep grep_search glob find_by_name replace_file_content multi_replace_file_content'.split(' '))
const SHELL_TOOLS = new Set(['bash', 'shell', 'run_command', 'execute_command', 'terminal', 'exec'])
const FILE_KEYS = 'file_path filePath path Path AbsolutePath absolutePath DirectoryPath SearchPath target_file TargetFile filename notebook_path source src from destination dest to old_path new_path target'.split(' ')
const SHELL_WRAPPERS = new Set(['env', 'command', 'nohup', 'sudo', 'time', 'xargs'])
const WRAPPER_VALUE_OPTS = {
  env: new Set(['-u', '--unset', '-C', '--chdir']),
  sudo: new Set('-u --user -g --group -h --host -p --prompt -r --role -t --type -C --close-from -D --chdir -R --chroot -T --command-timeout -U --other-user'.split(' ')),
  xargs: new Set('-a --arg-file -d --delimiter -E -e -I -i -L -l --max-lines -n --max-args -P --max-procs -s --max-chars --process-slot-var'.split(' ')),
  time: new Set(['-f', '--format', '-o', '--output'])
}
const NESTED_SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh'])
const MAX_SEGMENTS = 32
const SHELL_PROTECTED_CMDS = new Set('cat head tail less more bat nl tac rev grep egrep fgrep rg ag ack sed awk gawk cut sort uniq wc strings xxd od hexdump base64 source . cp mv ln install rsync tar zip unzip gzip bzip2 xz dd scp sftp curl wget rm unlink shred truncate chmod chown touch tee git code vi vim nano python python3 node perl ruby php'.split(' '))
const REGEX_META = /[.+^$\{}()|[\\]\\\\]/g

function loadConfig() {
  try {
    const parsed = JSON.parse(fs.readFileSync(SETTINGS_PATH, 'utf8'))
    return {
      softScrubEnabled: typeof parsed.softScrubEnabled === 'boolean' ? parsed.softScrubEnabled : true,
      fileRules: Array.isArray(parsed.fileRules) ? parsed.fileRules : DEFAULT_RULES
    }
  } catch { return { softScrubEnabled: true, fileRules: DEFAULT_RULES } }
}
function globToRegExp(pattern) {
  const norm = String(pattern).replace(/\\\\/g, '/').replace(/\\/+/g, '/').trim().replace(/^!\\s*/, '')
  let out = '^'
  for (let i = 0; i < norm.length; ) {
    const ch = norm[i]
    if (ch === '*') {
      if (norm[i + 1] === '*') {
        if (norm[i + 2] === '/') { out += '(?:.*/)?'; i += 3; continue }
        out += '.*'; i += 2; continue
      }
      out += '[^/]*'; i += 1; continue
    }
    if (ch === '?') { out += '[^/]'; i += 1; continue }
    out += ch.replace(REGEX_META, '\\\\$&'); i += 1
  }
  return new RegExp(out + '$', 'i')
}
function matchGlob(pattern, candidate) {
  const p = String(pattern || '').trim()
  if (!p) return false
  const norm = String(candidate || '').replace(/\\\\/g, '/').replace(/\\/+/g, '/').replace(/^\\.\\//, '')
  const re = globToRegExp(p)
  return re.test(norm) || (!p.includes('/') && re.test(norm.split('/').pop() || norm))
}
function evalPath(candidate, rules) {
  let hard = null, soft = null
  for (const r of rules) {
    if (!r || r.enabled === false || !matchGlob(r.pattern, candidate)) continue
    if (r.mode === 'allow') return { mode: 'allow', rule: r }
    if (r.mode === 'hard' && !hard) hard = r
    else if (r.mode === 'soft-scrub' && !soft) soft = r
  }
  return hard ? { mode: 'hard', rule: hard } : soft ? { mode: 'soft-scrub', rule: soft } : null
}

function splitSegments(str) {
  const out = []
  let cur = '', q = null
  for (let i = 0; i < str.length; i += 1) {
    const ch = str[i]
    if (q) {
      if (ch === q) q = null
      else if (ch === '\\\\' && q === '"' && i + 1 < str.length) { cur += ch + str[++i]; continue }
      cur += ch; continue
    }
    if (ch === '"' || ch === "'") { q = ch; cur += ch; continue }
    if (ch === '\\\\' && i + 1 < str.length) { cur += ch + str[++i]; continue }
    const next = str[i + 1]
    if ((ch === '&' && next === '&') || (ch === '|' && next === '|')) { out.push(cur); cur = ''; i += 1; continue }
    if (ch === ';' || ch === '|' || ch === '\\n') { out.push(cur); cur = ''; continue }
    cur += ch
  }
  out.push(cur)
  return out
}

function tokenize(seg) {
  const tokens = []
  let cur = '', q = null
  for (let i = 0; i < seg.length; i += 1) {
    const ch = seg[i]
    if (q) {
      if (ch === q) q = null
      else if (ch === '\\\\' && q === '"' && i + 1 < seg.length) cur += seg[++i]
      else cur += ch
      continue
    }
    if (ch === '"' || ch === "'") { q = ch; continue }
    if (/\\s/.test(ch)) { if (cur) { tokens.push(cur); cur = '' } continue }
    if (ch === '\\\\' && i + 1 < seg.length) { cur += seg[++i]; continue }
    cur += ch
  }
  if (cur) tokens.push(cur)
  return tokens
}

function evaluate(toolName, input, rules) {
  const tool = String(toolName || '').trim().toLowerCase()
  const active = rules.filter((r) => r && r.enabled !== false)
  if (!tool || !active.some((r) => r.mode !== 'allow')) return null
  if (FILE_TOOLS.has(tool) && input && typeof input === 'object') {
    const cands = []
    for (const k of FILE_KEYS) if (typeof input[k] === 'string' && input[k].trim()) cands.push(input[k].trim())
    if (Array.isArray(input.paths)) for (const x of input.paths) if (typeof x === 'string' && x.trim()) cands.push(x.trim())
    for (const c of cands) {
      const m = evalPath(c, active)
      if (m && m.mode !== 'allow') {
        return \`Blocked by Orca File Protection (\${m.mode}, rule "\${m.rule.pattern}"): direct access to "\${c}" is not allowed.\`
      }
    }
    return null
  }
  if (SHELL_TOOLS.has(tool)) {
    const cmd = typeof input === 'string'
      ? input
      : input && typeof input === 'object'
        ? input.command || input.CommandLine || input.cmd || input.script || ''
        : ''
    if (!cmd) return null
    const queue = splitSegments(String(cmd))
    for (let qi = 0; qi < queue.length && qi < MAX_SEGMENTS; qi += 1) {
      const seg = queue[qi]
      const toks = tokenize(seg.trim())
      let idx = 0
      while (idx < toks.length) {
        if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(toks[idx])) { idx += 1; continue }
        const w = (toks[idx].split('/').pop() || toks[idx]).toLowerCase()
        if (SHELL_WRAPPERS.has(w)) {
          const valOpts = WRAPPER_VALUE_OPTS[w]
          idx += 1
          while (idx < toks.length && toks[idx].startsWith('-')) {
            const flag = toks[idx]; idx += 1
            if (flag === '--') break
            if (!flag.includes('=') && valOpts && valOpts.has(flag) && idx < toks.length) idx += 1
          }
          continue
        }
        break
      }
      const cmdTok = toks[idx]
      if (!cmdTok) continue
      const base = (cmdTok.split('/').pop() || cmdTok).toLowerCase()
      let nestedBodyIdx = -1
      if (NESTED_SHELLS.has(base)) {
        const cIdx = toks.findIndex((t, i) => i > idx && /^-[a-zA-Z]*c$/.test(t))
        if (cIdx !== -1 && toks[cIdx + 1]) {
          queue.push(...splitSegments(toks[cIdx + 1]))
          nestedBodyIdx = cIdx + 1
        }
      }
      const hasRedirect = seg.includes('<') || seg.includes('>')
      if (nestedBodyIdx !== -1 && !hasRedirect) continue
      if (!SHELL_PROTECTED_CMDS.has(base) && !hasRedirect) continue
      for (let i = idx + 1; i < toks.length; i += 1) {
        if (i === nestedBodyIdx) continue
        const arg = toks[i]
        if (arg.startsWith('-') && !arg.includes('=')) continue
        const clean = arg.replace(/^[0-9]*>>?/, '').replace(/^</, '').replace(/^--?[A-Za-z0-9_-]+=/, '')
        if (!clean) continue
        const cands = [clean]
        const extra = clean.match(/[A-Za-z0-9_./~-]+/g)
        if (extra && extra.length > 1) cands.push(...extra)
        for (const c of cands) {
          const m = evalPath(c, active)
          if (m && m.mode !== 'allow') {
            return \`Blocked by Orca File Protection (\${m.mode}, rule "\${m.rule.pattern}"): command "\${base}" cannot access, copy, rename, or delete "\${c}".\`
          }
        }
      }
    }
    if (queue.length > MAX_SEGMENTS) {
      return \`Blocked by Orca File Protection: command exceeds the \${MAX_SEGMENTS}-segment inspection limit.\`
    }
  }
  return null
}

let raw = '', payload
try { raw = fs.readFileSync(0, 'utf8') } catch { process.exit(0) }
if (!raw.trim()) process.exit(0)
try { payload = JSON.parse(raw) } catch { process.exit(0) }
const cfg = loadConfig()
if (!cfg.softScrubEnabled) process.exit(0)
const toolName = payload?.toolCall?.name ?? payload?.tool_name ?? payload?.toolName ?? payload?.tool ?? ''
const toolInput = payload?.toolCall?.args ?? payload?.tool_input ?? payload?.toolInput ?? payload?.input ?? null
const reason = evaluate(toolName, toolInput, cfg.fileRules)
if (!reason) process.exit(0)
const out = AGENT === 'claude'
  ? { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } }
  : { decision: 'deny', reason }
process.stdout.write(JSON.stringify(out) + '\\n')`
}

function buildAntigravityGuardCommand(scriptPath: string): string {
  if (process.platform === 'win32') {
    return `cmd.exe /d /v:off /c "set ELECTRON_RUN_AS_NODE=1&& "${process.execPath}" "${scriptPath}" antigravity"`
  }
  return `ELECTRON_RUN_AS_NODE=1 "${process.execPath}" "${scriptPath}" antigravity`
}

/**
 * Writes the standalone guard script and registers/removes the `"orca-file-protection"` bundle
 * in `~/.gemini/config/hooks.json` so Antigravity Native Chat + CLI enforce Mode 1 (`Soft + Scrub`).
 */
export async function syncFileProtectionHooks(
  settingsPath: string,
  softScrubEnabled: boolean
): Promise<void> {
  try {
    const scriptPath = getFileProtectionGuardScriptPath()
    await fs.mkdir(path.dirname(scriptPath), { recursive: true, mode: 0o700 })
    await fs.writeFile(scriptPath, buildFileProtectionGuardScript(settingsPath), { mode: 0o700 })

    const hooksJsonPath = getAntigravityHookConfigPath()
    let existing: Record<string, unknown> = {}
    try {
      const raw = await fs.readFile(hooksJsonPath, 'utf8')
      const parsed: unknown = JSON.parse(raw)
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
        // Never overwrite an existing non-object hooks.json.
        return
      }
      existing = parsed as Record<string, unknown>
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') {
        // Preserve existing hooks.json on parse or read failure.
        return
      }
      // Only create ~/.gemini/config/hooks.json if ~/.gemini exists (Antigravity is installed).
      try {
        await fs.stat(path.join(os.homedir(), '.gemini'))
      } catch {
        return
      }
    }

    if (softScrubEnabled) {
      existing[ANTIGRAVITY_HOOK_BUNDLE_KEY] = {
        PreToolUse: [
          {
            matcher: '*',
            hooks: [
              {
                type: 'command',
                command: buildAntigravityGuardCommand(scriptPath),
                timeout: 5
              }
            ]
          }
        ]
      }
    } else {
      delete existing[ANTIGRAVITY_HOOK_BUNDLE_KEY]
    }

    await fs.mkdir(path.dirname(hooksJsonPath), { recursive: true, mode: 0o700 })
    await fs.writeFile(hooksJsonPath, `${JSON.stringify(existing, null, 2)}\n`, { mode: 0o600 })
  } catch {
    // Non-fatal: never break shield refresh if hooks.json is unwritable.
  }
}
