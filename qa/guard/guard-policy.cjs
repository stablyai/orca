'use strict'
// Pure decisions, no I/O. Every function returns null (allowed) or a reason (refused). In doubt: a reason.
const OWN = /^qamove1[a-z]$/i
// Everything about the machine comes from machine.json beside this file. It is never committed; without it nothing runs.
const M = JSON.parse(require('fs').readFileSync(require('path').join(__dirname, 'machine.json'), 'utf8')); for (const k of ['user', 'box']) if (!/^[a-z0-9-]+$/i.test(M[k] || '')) throw new Error('machine.json: ' + k); if (!Array.isArray(M.distros)) throw new Error('machine.json: distros')
const esc = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), USER = new RegExp(`^${esc(M.user)}[. ]*$`, 'i'), BOX = new RegExp(`^${esc(M.box)}$`, 'i'), PROTECTED = new RegExp(['\\bubuntu-?\\d\\d\\.?\\d\\d', ...M.distros.map((d) => `\\b${esc(d)}\\b`)].join('|'), 'i')
const LAUNCH = 'wsl|wslg|wslconfig|wslhost|wslrelay|bash|ubuntu[\\w.-]*|debian|kali[\\w.-]*|opensuse[\\w.-]*|sles[\\w.-]*|oraclelinux[\\w.-]*|fedora[\\w.-]*|archlinux|alpine|pengwin'
const LAUNCHER = new RegExp(`^(?:${LAUNCH})$`, 'i')
const LAUNCHER_IN_TEXT = new RegExp(`(?:^|[^\\w.-])(?:${LAUNCH})(?:\\.exe)?(?=$|[\\s"'\`&|;,()<>])`, 'i')
const SHELL = /^(cmd|powershell|pwsh|powershell_ise|conhost|openconsole|wscript|cscript|mshta|wt|rundll32|schtasks|wmic|forfiles|start|explorer|sh|dash|zsh)$/i

const text = (v) => (typeof v === 'string' ? v : Buffer.isBuffer(v) || v instanceof Uint8Array ? Buffer.from(v).toString('utf8') : v && typeof v.href === 'string' ? v.href : v == null ? '' : String(v))
function decode(s) { let out = s; for (let i = 0; i < 4 && /%[0-9a-f]{2}/i.test(out); i++) { let next; try { next = decodeURIComponent(out) } catch { next = out.replace(/%([0-9a-f]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16))) } if (next === out) break; out = next } return out }
const base = (file) => text(file).replace(/^["']|["']$/g, '').split(/[\\/]/).pop().replace(/[. ]+$/, '').replace(/\.(exe|com|cmd|bat)$/i, '')

// The owner's home. Only the box folder in it is ours; every other home folder is refused too, also as a short name (ABCDEF~1) or a wildcard.
const Q = `C:\\Users\\${M.user}\\${M.box}`, SHARED = /^(public|default|default user|all users|desktop\.ini)$/i
let onWindows = process.platform === 'win32'
function checkHome(full) {
  const out = []; for (const raw of full.split(/\\+/)) { if (raw === '' || raw === '.') continue; if (/^\.\.[. ]*$/.test(raw)) { if (out.length > 1) out.pop(); continue } out.push(raw.replace(/(?<=.):.*$/, (m) => (out.length ? '' : m)).replace(/[. ]+$/, '')) }
  const [, top, who, own] = out; if (/^(documents and settings|docume~\d.*)$/i.test(top || '')) return 'old name of the home folders'
  if (!/^users$/i.test(top || '') || who === undefined || SHARED.test(who)) return null
  if (!USER.test(who)) return `home folder ${who}`
  return BOX.test(own || '') ? null : "the owner's folder" }
/** Home folders named anywhere in a text, after slashes became backslashes. */
function checkHomeText(t) {
  const one = t.replace(/\\{2,}/g, '\\'); if (/documents and settings|docume~\d/i.test(one)) return 'old name of the home folders'; if (/(^|[^a-z0-9])[a-z]:users(?=\\|$)/i.test(one)) return 'drive-relative path'
  for (const m of one.matchAll(/(?<=^|[\s"'`=(,;:@]|\\mnt\\[a-z]|[a-z]\$|\\)users\\([^\\"'`<>|;,\r\n]+)((?:\\[^\\"'`<>|;,\r\n]*)*)/gi)) {
    const before = one.slice(0, m.index); if (before && !/(^|[\s"'`=(,;@])\\$|(^|[^a-z0-9])[a-z][:|]\\$|\\mnt\\[a-z]\\$|[a-z]\$\\$|[?.]\\$/i.test(before)) continue
    if (/^(public|default|all users)\b/i.test(m[1])) continue
    if (!USER.test(m[1])) return `home folder ${m[1].slice(0, 40)}`
    let depth = 0, first = true; for (const raw of m[2].split('\\').slice(1)) { const seg = raw.trim().split(/\s/)[0]; if (first && !BOX.test(seg)) return "the owner's folder"; first = false; if (/^\.\.\.*$/.test(seg)) depth--; else if (seg && seg !== '.') depth++; if (depth < 1) return "the owner's folder" }
    if (first) return "the owner's folder" }
  return null }

/** drives: Map of allowed upper-case letter -> true. cwd: folder that relative paths start from. */
function checkPath(value, drives, cwd) {
  if (typeof value === 'number' || value == null) return null
  const raw = text(value); if (!raw) return null
  for (const form of new Set([raw, decode(raw)])) { const r = checkOnePath(form, drives, cwd); if (r) return r }
  return null
}
function checkOnePath(s, drives, cwd) {
  if (/\0/.test(s)) return 'NUL in path'
  let p = s.trim().replace(/^file:/i, '').replace(/\//g, '\\')
  if (/^file:/i.test(s.trim())) { p = p.replace(/^\\{3,}(?=[a-z][:|])/i, '').replace(/^\\{4,}/, '\\\\') }
  if (/globalroot|\\device\\|harddiskvolumeshadow/i.test(p)) return 'device path'
  p = p.replace(/^\\{2,}[?.]\\+UNC\\+/i, '\\\\').replace(/^\\\?\?\\+UNC\\+/i, '\\\\').replace(/^\\{2,}[?.]\\+(?=[a-z]:)/i, '').replace(/^\\\?\?\\+(?=[a-z]:)/i, '')
  if (/^\\{2,}[?.]\\+volume\{/i.test(p)) return 'volume path'
  const unc = /^\\{2,}([^\\]+)\\*([^\\]*)(.*)$/.exec(p)
  if (unc && !/^[?.]$/.test(unc[1])) {
    if (!/^wsl/i.test(unc[1])) return onWindows || /^\\\\/.test(s.trim()) ? `network share ${unc[1]}` : checkText(s, drives)
    const share = unc[2].replace(/[. ]+$/, '')
    if (!OWN.test(share) || share !== unc[2]) return `share ${unc[1]}\\${unc[2] || '(root)'}`
    let depth = 0; for (const seg of unc[3].split(/\\+/)) { if (/^\.\.[. ]*$/.test(seg)) depth--; else if (seg && seg !== '.') depth++; if (depth < 0) return 'leaves its share' }
  }
  if (/^\\{2,}[?.](\\|$)/.test(p) && !/^\\{2,}[?.]\\+(pipe\\|nul$)/i.test(p)) return 'device path'
  const letter = /^\\*([a-z])[:|]/i.exec(p)
  if (letter && !drives.has(letter[1].toUpperCase())) return `drive ${letter[1].toUpperCase()}:`
  let full = letter ? p.replace(/^\\+/, '').replace(/^(.)\|/, '$1:') : null
  if (full && full.length > 2 && full[2] !== '\\') return 'drive-relative path'
  if (!full && onWindows && !unc) { if (/^\\(?!\\)/.test(p)) full = 'C:' + p; else if (cwd && /(^|\\)\.\.[. ]*(\\|$)/.test(p)) full = `${text(cwd).replace(/\//g, '\\').replace(/^\\\\\?\\/, '')}\\${p}` }
  if (full && /^[a-z]:/i.test(full)) { const h = checkHome(full); if (h) return h }
  return checkText(s, drives)
}
/** Every share, distro name and drive letter anywhere in a string. */
function checkText(value, drives, linux = false) {
  const raw = text(value); if (!raw) return null
  for (const form of new Set([raw, decode(raw)])) {
    const t = form.replace(/\//g, '\\')
    for (const m of t.matchAll(/(?:^|[^\w.-])wsl(?:\.localhost|\$)[. ]*(?:@[\w]+)?(\\*)([^\\"'`<>|\s;,)]*)/gi)) {
      if (!m[1] || !OWN.test(m[2])) return `share ${m[2] || '(root)'}` }
    if (/wsl[$.]?[^\w]{0,2}localhost/i.test(t.replace(/wsl\.localhost/gi, ''))) return 'odd share spelling'
    if (PROTECTED.test(t)) return 'names a protected distro'
    if (/globalroot/i.test(t)) return 'device path'
    if (/\\\\[\w.-]+\\[a-z]\$/i.test(t)) return 'admin share'
    const home = checkHomeText(t); if (home) return home
    const letters = linux ? /^()([a-z]):(?=\\)/gi : /(^|[\s"'`=(,;@&|<>\\])([a-z]):(?=\\|["'\s]|$)/gi
    for (const m of t.matchAll(letters)) if (!drives.has(m[2].toUpperCase())) return `drive ${m[2].toUpperCase()}:`
  }
  return null
}
const LIST_FLAG = /^(--running|--quiet|--verbose|--all|-q|-v)$/
function checkWsl(args, drives) {
  const a = args.map(text)
  if (/^(--list|-l)$/.test(a[0] || '')) return a.slice(1).every((x) => LIST_FLAG.test(x)) ? null : 'wsl list with another option'
  if (a.length === 1 && /^(--status|--version)$/.test(a[0])) return null
  if (a.length === 2 && /^(--terminate|-t)$/.test(a[0])) return OWN.test(a[1]) ? null : `terminate ${a[1]}`
  if (!/^(-d|--distribution)$/.test(a[0] || '')) return 'wsl without a distro of mine first'
  if (!OWN.test(a[1] || '')) return `wsl distro ${a[1]}`
  const rest = a.slice(2)
  const stop = rest.findIndex((x) => /^(--exec|-e|--)$/.test(x)); const options = stop < 0 ? rest : rest.slice(0, stop)
  if (options.some((x) => /^(-d|--distribution|--distribution-id|--system|--shutdown|--unregister|--set-default|-s|--import|--export|--install|--mount|--unmount|--manage|--update|--terminate|-t)$/.test(x))) return 'second wsl action'
  for (const x of rest) { const r = checkText(x, drives, true); if (r) return r; if (/\bwsl(?:g|config)?\.exe\b/i.test(x)) return 'wsl.exe from inside' }
  return null
}
function tokenize(line) { const out = []; let cur = '', q = false, any = false; for (const c of line) { if (c === '"') { q = !q; any = true } else if (/\s/.test(c) && !q) { if (cur || any) out.push(cur); cur = ''; any = false } else cur += c } if (cur || any) out.push(cur); return out }
function checkEncoded(args) {
  for (let i = 0; i < args.length; i++) if (/^[-/]e(nc|ncodedcommand|c|n|nco|ncod|ncode|ncoded\w*)?$/i.test(args[i])) return { blob: args[i + 1] || '' }
  return null }
// Programs that may start, by full path. Everything else is refused, whatever it is called.
const SYS = 'C:\\Windows\\System32', ELECTRON = Q + '\\src\\node_modules\\electron\\dist\\electron.exe'
const PROGRAMS = new Map(Object.entries({ [SYS + '\\wsl.exe']: 'wsl', [SYS + '\\cmd.exe']: 'cmd', [SYS + '\\reg.exe']: 'reg', [SYS + '\\where.exe']: 'where', [SYS + '\\icacls.exe']: 'icacls', [SYS + '\\WindowsPowerShell\\v1.0\\powershell.exe']: 'powershell', 'C:\\Program Files\\PowerShell\\7\\pwsh.exe': 'powershell', 'C:\\Program Files\\Git\\cmd\\git.exe': 'git', 'C:\\Program Files\\Git\\bin\\git.exe': 'git', 'C:\\Program Files\\Git\\mingw64\\bin\\git.exe': 'git', [Q + '\\stub-bin\\gh.exe']: 'stub', [Q + '\\stub-bin\\glab.exe']: 'stub', 'C:\\Program Files\\nodejs\\node.exe': 'node', [ELECTRON]: 'node' }).map(([k, v]) => [k.toLowerCase(), v]))
const BARE = { wsl: 'wsl', cmd: 'cmd', reg: 'reg', where: 'where', icacls: 'icacls', powershell: 'powershell', pwsh: 'powershell', git: 'git', gh: 'stub', glab: 'stub', node: 'node' }
/** how.resolve(name): the full path Windows would start; how.isNode(full): this file is byte for byte our Electron or Node. */
function programKind(file, how = {}) {
  const f = text(file).replace(/^"(.*)"$/, '$1'); let full = f.replace(/\//g, '\\').replace(/^\\\\\?\\(?=[a-z]:)/i, '')
  if (!/[\\/]/.test(f)) { if (!how.resolve) return BARE[base(f).toLowerCase()] && /^[\w-]+(\.exe)?$/i.test(f) ? BARE[base(f).toLowerCase()] : null; const hit = how.resolve(f); if (!hit) return null; full = hit.replace(/\//g, '\\') }
  if (/(^|\\)\.\.?(\\|$)/.test(full)) return null
  return PROGRAMS.get(full.toLowerCase()) ?? (how.isNode && how.isNode(/[\\/]/.test(f) ? f : full) ? 'node' : null) }
const BUILTIN = /^(echo\.?|set|cd|chdir|dir|type|exit|rem|ver|vol|chcp|title|cls|pushd|popd|md|mkdir|setlocal|endlocal)$/i
function checkCmd(a, drives, how) {
  const at = a.findIndex((x) => /^\/[ck]/i.test(x)); if (at < 0 || /^\/k/i.test(a[at])) return 'interactive cmd'
  let line = [a[at].slice(2), ...a.slice(at + 1)].join(' ').trim(); if (/^"[\s\S]*"$/.test(line) && (/^""/.test(line) || (line.match(/"/g) || []).length === 2)) line = line.slice(1, -1)
  for (const part of line.replace(/\^/g, '').split(/[&|()\r\n]+/)) { const cmd = part.trim().replace(/^@+/, ''); if (!cmd) continue
    const m = /^(?:"([^"]*)"|([^\s<>",;=]+))/.exec(cmd); const word = m ? m[1] ?? m[2] : cmd; if (BUILTIN.test(word)) continue
    if (/[%!]/.test(word)) return 'cmd runs a name from a variable'
    const r = checkSpawn(word, tokenize(cmd.slice(m ? m[0].length : 0)), null, drives, how); if (r) return `cmd: ${r}` }
  return null }
const PS_WORDS = /^(if|else|elseif|foreach|for|while|do|until|try|catch|finally|param|function|filter|return|throw|exit|switch|break|continue|begin|process|end|in|trap|select|where|sort|group|measure|echo|write|ls|dir|gci|gc|gi|gp|cat|type|cd|pwd|sls|gcim|gwmi|gps|gsv|tee|ft|fl|out|default|true|false|null)$/i
const PS_NO = /\b(Start-(Process|Job|Service|ScheduledTask)|Invoke-(Expression|Item|Command|CimMethod|WmiMethod|WebRequest|RestMethod)|(Stop|Restart|Suspend|Debug)-\w+|(New|Set|Remove|Rename|Clear|Copy|Move)-Item(Property)?\b[^;|\n]*\b(HKCU|HKLM|HKEY|Registry)|(New|Set|Remove|Rename|Clear)-ItemProperty|New-Service|Register-\w+|Set-ExecutionPolicy|Add-Type|SetEnvironmentVariable|DllImport|ProcessStartInfo|Diagnostics\.Process|GetFolderPath|SpecialFolder|Shell Folders|UserProfile'|ComObject|Reflection\.Assembly|FromBase64|FromCimInstance|iex|saps|kill|spps|ii|icm)\b/i
function checkPowerShell(a, drives, how) {
  if (!a.some((x) => /^[-/]nop(rofile)?$/i.test(x))) return "PowerShell would load the owner's profile"; if (a.some((x) => /^[-/]noe/i.test(x))) return 'interactive PowerShell'; if (a.some((x) => /^[-/]f(i|il|ile)?$/i.test(x))) return 'PowerShell script file'
  const at = a.findIndex((x) => /^[-/]c(o|om|omm|omma|omman|ommand)?$/i.test(x)), enc = checkEncoded(a); let line
  if (enc) { line = Buffer.from(enc.blob, 'base64').toString('utf16le'); if (!enc.blob || !/^[\t\r\n\x20-\x7e]+$/.test(line)) return 'unreadable encoded command'; const r = checkText(line, drives); if (r) return r } else if (at >= 0 && a[at + 1] !== undefined && a[at + 1] !== '-') line = a.slice(at + 1).join(' '); else return 'interactive PowerShell'
  const code = line.replace(/`/g, ''); const no = PS_NO.exec(code); if (no) return `PowerShell uses ${no[0].slice(0, 40)}`; if (LAUNCHER_IN_TEXT.test(code)) return 'launcher in arguments'
  if (/&\s*[$(]|(^|[\s;|{(])\.\s+[$('"\\\w]/.test(code)) return 'PowerShell runs a computed name'
  for (const m of code.matchAll(/[\w.:\\/~ -]*?([\w.-]+)\.(exe|cmd|bat|com|ps1|psm1|vbs|js|msi|lnk)\b/gi)) if (!/^exe$/i.test(m[2]) || !BARE[m[1].toLowerCase()] || /^(wsl|node)$/i.test(m[1])) return `PowerShell names ${m[1]}.${m[2]}`
  const bare = code.replace(/'(?:[^']|'')*'/g, "''").replace(/"[^"]*"/g, '""')
  for (const part of bare.split(/[;|{}()=\r\n&]+|\b(?:return|else|try|finally|do|begin|process|end)\b/i)) { const w = /^\s*([a-z][\w.-]*)(?=\s|$)/i.exec(part)?.[1]; if (!w || PS_WORDS.test(w) || /^[a-z]+-[a-z]+$/i.test(w) || /^(git|reg|icacls)$/i.test(w)) continue; if (/^\s*[a-z][\w.-]*\s*$/i.test(part) || /\s/.test(part.trim())) return `PowerShell runs ${w}` }
  if (/\breg(\.exe)?\s+(?!query\b)\w/i.test(bare)) return 'registry write'
  return null }
const GIT_RUNS = /^(core\.(sshcommand|editor|pager|askpass|fsmonitor|hookspath|gitproxy)|sequence\.editor|diff\.external|gpg\.program|gpg\.\w+\.program|credential(\..*)?\.helper|(diff|merge|filter|difftool|mergetool)\..*\.(command|textconv|driver|clean|smudge|process|cmd|path)|pager\..*|alias\..*|uploadpack\..*|protocol\.ext\.allow)$/i
function checkGit(a) {
  for (let i = 0; i < a.length; i++) { const c = a[i] === '-c' ? a[i + 1] || '' : /^--config-env/.test(a[i]) ? 'alias.x=!' : null
    if (c !== null) { const [k, ...v] = c.split('='); const value = v.join('='); if (GIT_RUNS.test(k) && !/^(|true|false|cat|:)$/i.test(value) && !(/hookspath/i.test(k) && /^(\/dev\/null|nul)$/i.test(value))) return `git would run ${k}` }
    if (/^ext::|^--(upload-pack|receive-pack|exec|extcmd|open-files-in-pager)\b/i.test(a[i])) return `git would run ${a[i].slice(0, 30)}` }
  return null }
/** A process start. args: without argv0. */
function checkSpawn(file, args, cwd, drives, how = {}) {
  const f = text(file); const a = (args || []).map(text)
  if (!f.trim()) return 'no program'
  const c = checkPath(cwd, drives); if (c) return `cwd: ${c}`
  const p = checkPath(f, drives); if (p) return p
  const kind = programKind(f, how); if (!kind) return `program not on the allow list: ${base(f)}`
  if (kind === 'wsl') return checkWsl(a, drives)
  for (const x of [...a, a.join(' ')]) { const r = checkText(x, drives); if (r) return r; if (/\b(wsl|wslg|wslconfig)\.exe\b/i.test(x)) return 'launcher in arguments' }
  if (kind === 'cmd') return checkCmd(a, drives, how); if (kind === 'powershell') return checkPowerShell(a, drives, how); if (kind === 'git') return checkGit(a)
  if (kind === 'reg' && !/^query$/i.test(a[0] || '')) return 'registry write'
  if (kind === 'where' && a.some((x) => /^\/r/i.test(x))) return 'search through folders'
  return null
}
/** A native call that takes paths or other text; program starts go through nativeStart. */
function checkNativeString(value, drives) { const s = text(value); return checkPath(s, drives) }
const NATIVE_START = { spawnDetachedIsolated: [0, 1, 2, 3], spawnDetachedAppIsolated: [0, 1, 2, 3], spawnSuspendedInJob: [1, 2, 3, 4], spawnSuspendedWithJobList: [1, 2, 3, 4], connect: [null, 1, 2, 3], startProcess: [0, null, null, null] }
/** What a call into one of our add-ons would do. null: not a start. Else { why, kind, env } with env the index of the environment. */
function nativeStart(name, args, drives, how) {
  if (/credential/i.test(name)) return { why: "the owner's Credential Manager" }
  const at = Object.hasOwn(NATIVE_START, name) ? NATIVE_START[name] : null; if (!at) return /spawn|execute|createprocess|launch/i.test(name) && !/^(isolatedSpawnBreaksAwayFromJob|resumeSpawned|hasNativeExport)$/.test(name) ? { why: 'unknown way to start a program' } : null
  const [fi, ci, di, ei] = at; const argv = ci === null ? [] : tokenize(text(args[ci])); const file = fi === null ? argv[0] : text(args[fi])
  if (ci === null) { const kind = programKind(file, how); return { why: checkPath(file, drives) || (kind ? null : `program not on the allow list: ${base(file)}`), kind, env: null } }
  if (fi !== null && argv.length && base(argv[0]).toLowerCase() !== base(file).toLowerCase()) return { why: 'program and command line differ' }
  return { why: checkSpawn(file, argv.slice(1), di === null ? null : args[di], drives, how), kind: programKind(file, how), env: ei } }
/** Windows permission text (D:P(A;;FA;;;SY)...) looks like drive D:. Only for the two calls that take it, never as their first argument, and only in its exact form: it has no slash, dot or space, so it can't name a file. */
const isPermissionText = (name, index, value) => index > 0 && /^(createFileWithDacl|setDaclSddl(Async)?)$/.test(name) && typeof value === 'string' && /^D:(P|AI|AR|PAI)?(\([AD];[A-Z]*;[A-Z0-9x]*;;;[A-Z0-9-]+\))+$/.test(value)
/** The name of a pipe path, lower case, '' for the list of all pipes, or null when it is no pipe path. */
function pipeName(value) { const m = /^[\\/]{2}[?.][\\/]+(?:globalroot[\\/]+device[\\/]+(?:namedpipe)|pipe)(?:[\\/]+(.*))?$/i.exec(text(value).trim()) ?? /^[\\/]{2}[^\\/]+[\\/]+pipe[\\/]+(.*)$/i.exec(text(value).trim()); return m ? (m[1] || '').toLowerCase() : null }
/** Names that carry the pid of the process that made them. */
const pipePid = (name) => Number(/^(?:orca|orca-agent|crashpad)[-_](\d+)[-_]/.exec(name)?.[1] ?? 0)
function parseDrives(spec) {
  if (!/^[A-Z](,[A-Z])*$/.test(spec || '')) return null
  return new Set(spec.split(',')) }
module.exports = { checkPath, checkText, checkWsl, checkSpawn, checkNativeString, nativeStart, programKind, parseDrives, isPermissionText, pipeName, pipePid, base, ELECTRON, asWindows: (v) => { onWindows = v } }
