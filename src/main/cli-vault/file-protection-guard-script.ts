import { DEFAULT_FILE_PROTECTION_RULES } from '../../shared/agent-secrets/file-protection-rules'

export function buildFileProtectionGuardScript(settingsPath: string): string {
  const defaultRulesJson = JSON.stringify(DEFAULT_FILE_PROTECTION_RULES)
  const settingsPathJson = JSON.stringify(settingsPath)
  return `#!/usr/bin/env node
import fs from 'node:fs'
import path from 'node:path'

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
const SHELL_KEYWORDS = new Set('if then else elif fi do done while until for in case esac select time ! coproc'.split(' '))
const NESTED_SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh'])
const MAX_SEGMENTS = 32
const SHELL_PROTECTED_CMDS = new Set('cat head tail less more bat nl tac rev grep egrep fgrep rg ag ack sed awk gawk cut sort uniq wc strings xxd od hexdump base64 source . cp mv ln install rsync tar zip unzip gzip bzip2 xz dd scp sftp curl wget rm unlink shred truncate chmod chown touch tee git code vi vim nano python python3 node perl ruby php find'.split(' '))
const REC_ALWAYS = new Set(['mv', 'tar', 'zip', 'rsync', 'find', 'rg', 'ag', 'ack'])
const REC_FLAG = new Set(['rm', 'cp', 'chmod', 'chown', 'scp', 'grep', 'egrep', 'fgrep'])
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
function readParen(s, start) {
  let d = 1, q = null
  for (let i = start; i < s.length; i += 1) {
    const ch = s[i]
    if (q) { if (ch === q) q = null; else if (ch === '\\\\' && q === '"' && i + 1 < s.length) i += 1; continue }
    if (ch === '"' || ch === "'") { q = ch; continue }
    if (ch === '\\\\' && i + 1 < s.length) { i += 1; continue }
    if (ch === '(') d += 1
    else if (ch === ')') { d -= 1; if (d === 0) return { body: s.slice(start, i), end: i } }
  }
  return null
}
function readTick(s, start) {
  for (let i = start; i < s.length; i += 1) {
    if (s[i] === '\\\\' && i + 1 < s.length) { i += 1; continue }
    if (s[i] === '\`') return { body: s.slice(start, i), end: i }
  }
  return null
}
function splitSegments(str) {
  const out = [], extra = []
  let cur = '', q = null, unreliable = false
  for (let i = 0; i < str.length; i += 1) {
    const ch = str[i], next = str[i + 1]
    if (q === "'") { if (ch === "'") q = null; cur += ch; continue }
    if (q === '"') {
      if (ch === '"') { q = null; cur += ch; continue }
      if (ch === '\\\\' && i + 1 < str.length) { cur += ch + str[++i]; continue }
      if (ch === '$' && next === '(') { const r = readParen(str, i + 2); if (!r) { unreliable = true; break } extra.push(r.body); i = r.end; continue }
      if (ch === '\`') { const r = readTick(str, i + 1); if (!r) { unreliable = true; break } extra.push(r.body); i = r.end; continue }
      cur += ch; continue
    }
    if (ch === '"' || ch === "'") { q = ch; cur += ch; continue }
    if (ch === '\\\\' && i + 1 < str.length) { cur += ch + str[++i]; continue }
    if (ch === '$' && next === '(') { const r = readParen(str, i + 2); if (!r) { unreliable = true; break } extra.push(r.body); i = r.end; continue }
    if (ch === '\`') { const r = readTick(str, i + 1); if (!r) { unreliable = true; break } extra.push(r.body); i = r.end; continue }
    if ((ch === '&' && next === '&') || (ch === '|' && next === '|')) { out.push(cur); cur = ''; i += 1; continue }
    if (ch === '&') { const prev = i > 0 ? str[i - 1] : ''; if (prev !== '>' && prev !== '<' && next !== '>') { out.push(cur); cur = ''; continue } }
    if (ch === ';' || ch === '|' || ch === '\\n' || ch === '(' || ch === ')' || ch === '{' || ch === '}') { out.push(cur); cur = ''; continue }
    cur += ch
  }
  if (q !== null) unreliable = true
  out.push(cur)
  for (const b of extra) { const n = splitSegments(b); out.push(...n.segments); if (n.unreliable) unreliable = true }
  return { segments: out, unreliable }
}
function findDescendant(dirPath, active) {
  let visited = 0
  const walk = (d, pref, depth) => {
    if (depth > 6 || visited >= 1500) return null
    let entries; try { entries = fs.readdirSync(d, { withFileTypes: true }) } catch { return null }
    for (const e of entries) {
      if (visited >= 1500) return null
      visited += 1
      const rel = pref ? pref + '/' + e.name : e.name
      if (e.isDirectory()) { if (e.name !== 'node_modules' && e.name !== '.git') { const h = walk(path.join(d, e.name), rel, depth + 1); if (h) return h } continue }
      if (!e.isFile() && !e.isSymbolicLink()) continue
      const m = evalPath(rel, active)
      if (m && m.mode !== 'allow') return { target: rel, mode: m.mode, rule: m.rule }
    }
    return null
  }
  return walk(dirPath, '', 0)
}
function fallbackTextScan(cmdStr, active) {
  for (const t of cmdStr.match(/[A-Za-z0-9_./~-]+/g) || []) {
    const m = evalPath(t, active)
    if (m && m.mode !== 'allow') return \`Blocked by Orca File Protection (\${m.mode}, rule "\${m.rule.pattern}"): unparseable shell command references protected path "\${t}".\`
  }
  return null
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
      if (m && m.mode !== 'allow') return \`Blocked by Orca File Protection (\${m.mode}, rule "\${m.rule.pattern}"): direct access to "\${c}" is not allowed.\`
    }
    return null
  }
  if (SHELL_TOOLS.has(tool)) {
    const cmd = typeof input === 'string' ? input : input && typeof input === 'object' ? input.command || input.CommandLine || input.cmd || input.script || '' : ''
    if (!cmd) return null
    const cwd = (input && typeof input === 'object' && (input.cwd || input.Cwd || input.workingDirectory || input.working_directory)) || process.cwd()
    const parsed = splitSegments(String(cmd))
    if (parsed.unreliable) { const fb = fallbackTextScan(String(cmd), active); if (fb) return fb }
    const queue = [...parsed.segments]
    for (let qi = 0; qi < queue.length && qi < MAX_SEGMENTS; qi += 1) {
      const seg = queue[qi]
      const toks = tokenize(seg.trim())
      let idx = 0
      while (idx < toks.length) {
        if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(toks[idx]) || SHELL_KEYWORDS.has(toks[idx].toLowerCase())) { idx += 1; continue }
        const w = (toks[idx].split('/').pop() || toks[idx]).toLowerCase()
        if (SHELL_WRAPPERS.has(w)) {
          const valOpts = WRAPPER_VALUE_OPTS[w]
          idx += 1
          while (idx < toks.length && toks[idx].startsWith('-')) {
            const flag = toks[idx]; idx += 1
            if (flag === '--') break
            if (w === 'env' && (flag === '-S' || flag === '--split-string') && idx < toks.length) { queue.push(...splitSegments(toks[idx]).segments); idx += 1; continue }
            if (w === 'env' && (flag.startsWith('-S=') || flag.startsWith('--split-string='))) { queue.push(...splitSegments(flag.slice(flag.indexOf('=') + 1)).segments); continue }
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
          const n = splitSegments(toks[cIdx + 1])
          queue.push(...n.segments)
          if (n.unreliable) { const fb = fallbackTextScan(toks[cIdx + 1], active); if (fb) return fb }
          nestedBodyIdx = cIdx + 1
        }
      }
      const hasRedirect = seg.includes('<') || seg.includes('>')
      if (nestedBodyIdx !== -1 && !hasRedirect) continue
      if (!SHELL_PROTECTED_CMDS.has(base) && !hasRedirect) continue
      const isRec = REC_ALWAYS.has(base) || (REC_FLAG.has(base) && toks.slice(idx + 1).some((t) => t === '--recursive' || t === '--archive' || (t.startsWith('-') && !t.startsWith('--') && /[rRa]/.test(t.slice(1)))))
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
          if (m && m.mode !== 'allow') return \`Blocked by Orca File Protection (\${m.mode}, rule "\${m.rule.pattern}"): command "\${base}" cannot access, copy, rename, or delete "\${c}".\`
        }
        if (isRec && cwd) {
          try {
            const abs = path.resolve(cwd, clean)
            if (fs.statSync(abs).isDirectory()) {
              const hit = findDescendant(abs, active)
              if (hit) return \`Blocked by Orca File Protection (\${hit.mode}, rule "\${hit.rule.pattern}"): recursive "\${base}" on "\${clean}" would touch protected file "\${hit.target}".\`
            }
          } catch {}
        }
      }
    }
    if (queue.length > MAX_SEGMENTS) return \`Blocked by Orca File Protection: command exceeds the \${MAX_SEGMENTS}-segment inspection limit.\`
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
