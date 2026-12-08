export const GUARD_SCRIPT_SHELL_PARSER_SNIPPET = `
function readParen(s, start) {
  let d = 1, q = null
  for (let i = start; i < s.length; i += 1) {
    const ch = s[i]
    if (q) { if (ch === q) q = null; else if (ch === '\\\\' && q === '"' && i + 1 < s.length) i += 1; continue }
    if (ch === '"' || ch === "'") { q = ch; continue }
    if (ch === '\\\\' && i + 1 < s.length) { i += 1; continue }
    if (ch === '(') d += 1
    else if (ch === ')' && --d === 0) return { body: s.slice(start, i), end: i }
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
    if (ch === '#' && (cur.length === 0 || /\\s/.test(cur[cur.length - 1]))) { while (i + 1 < str.length && str[i + 1] !== '\\n') i += 1; continue }
      if (ch === '$' && next === '(') { const r = readParen(str, i + 2); if (!r) { unreliable = true; break } extra.push(r.body); i = r.end; continue }
      if (ch === '\`') { const r = readTick(str, i + 1); if (!r) { unreliable = true; break } extra.push(r.body); i = r.end; continue }
      cur += ch; continue
    }
    if (ch === '"' || ch === "'") { q = ch; cur += ch; continue }
    if (ch === '\\\\' && i + 1 < str.length) { cur += ch + str[++i]; continue }
    if (ch === '#' && (cur.length === 0 || /\\s/.test(cur[cur.length - 1]))) { while (i + 1 < str.length && str[i + 1] !== '\\n') i += 1; continue }
    if (ch === '$' && next === '(') { const r = readParen(str, i + 2); if (!r) { unreliable = true; break } extra.push(r.body); i = r.end; continue }
    if (ch === '\`') { const r = readTick(str, i + 1); if (!r) { unreliable = true; break } extra.push(r.body); i = r.end; continue }
    if ((ch === '&' && next === '&') || (ch === '|' && next === '|')) { out.push(cur); cur = ''; i += 1; continue }
    if (ch === '&') { const prev = i > 0 ? str[i - 1] : ''; if (prev !== '>' && prev !== '<' && next !== '>') { out.push(cur); cur = ''; continue } }
    if (ch === ';' || ch === '|' || ch === '\\n' || ch === '(' || ch === ')') { out.push(cur); cur = ''; continue }
    if (ch === '{') {
      const tr = cur.trim(), ws = tr ? tr.split(/\\s+/) : []
      let wi = 0
      while (wi < ws.length && SHELL_KEYWORDS.has(ws[wi].toLowerCase())) wi += 1
      const isFn = wi < ws.length && ws[wi].toLowerCase() === 'function' && wi + 2 === ws.length
      const isCo = wi > 0 && ws[wi - 1].toLowerCase() === 'coproc' && wi + 1 === ws.length
      if (isFn || ((next === undefined || /\\s/.test(next)) && (wi === ws.length || isCo))) { out.push(cur); cur = ''; continue }
    }
    if (ch === '}' && (cur.trim() === '' || /\\s$/.test(cur)) && (next === undefined || /[\\s;&|<>)]/.test(next))) { out.push(cur); cur = ''; continue }
    cur += ch
  }
  if (q !== null) unreliable = true
  out.push(cur)
  for (const b of extra) { const n = splitSegments(b); out.push(...n.segments); if (n.unreliable) unreliable = true }
  return { segments: out, unreliable }
}
function tokenize(seg) {
  const tokens = []
  let cur = '', q = null, inWord = false
  for (let i = 0; i < seg.length; i += 1) {
    const ch = seg[i]
    if (q) { if (ch === q) q = null; else if (ch === '\\\\' && q === '"' && i + 1 < seg.length) cur += seg[++i]; else cur += ch; continue }
    if (ch === '"' || ch === "'") { q = ch; inWord = true; continue }
    if (/\\s/.test(ch)) { if (cur) { tokens.push(cur); cur = '' } inWord = false; continue }
    if (ch === '#' && !inWord) break
    inWord = true
    cur += ch === '\\\\' && i + 1 < seg.length ? seg[++i] : ch
  }
  if (cur) tokens.push(cur)
  return tokens
}
`.trim()

export const GUARD_SCRIPT_RECURSIVE_OPERANDS_SNIPPET = `
const SEARCH_CMDS = new Set(['rg', 'ag', 'ack', 'grep', 'egrep', 'fgrep'])
const COPY_MOVE_CMDS = new Set(['cp', 'mv', 'rsync', 'scp'])
const REMOTE_SPEC_CMDS = new Set(['rsync', 'scp'])
const COMMON_SEARCH_VALS = '-e --regexp -f --file -m --max-count -A --after-context -B --before-context -C --context --color --colour'
const GREP_VAL_OPTS = new Set((COMMON_SEARCH_VALS + ' -d --directories -D --devices --include --exclude --exclude-dir --exclude-from --label').split(' '))
const RG_VAL_OPTS = new Set((COMMON_SEARCH_VALS + ' -g --glob --iglob -t --type -T --type-not -j --threads --max-depth -M --max-columns -E --encoding --colors --engine --pre --pre-glob -r --replace').split(' '))
const AG_ACK_VAL_OPTS = new Set((COMMON_SEARCH_VALS + ' -G --file-search-regex --ignore --ignore-dir -t --type --depth').split(' '))
const SEARCH_VAL_OPTS = { grep: GREP_VAL_OPTS, egrep: GREP_VAL_OPTS, fgrep: GREP_VAL_OPTS, rg: RG_VAL_OPTS, ag: AG_ACK_VAL_OPTS, ack: AG_ACK_VAL_OPTS }
const COPY_VAL_OPTS = {
  cp: new Set(['-t', '--target-directory', '-S', '--suffix', '--no-preserve']),
  mv: new Set(['-t', '--target-directory', '-S', '--suffix']),
  rsync: new Set('-e --rsh -f --filter --exclude --include --exclude-from --include-from --files-from --bwlimit --chmod --chown --compare-dest --copy-dest --link-dest --log-file --max-size --min-size --partial-dir --temp-dir --backup-dir --suffix --timeout --out-format'.split(' ')),
  scp: new Set(['-c', '-F', '-i', '-J', '-l', '-o', '-P', '-S']),
  tar: new Set('-f --file -C --directory -T --files-from -X --exclude-from --exclude -I --use-compress-program -b --blocking-factor --strip-components --transform'.split(' ')),
  zip: new Set(['-x', '-i', '-b', '-n', '-t', '-tt', '-P', '-s'])
}
const isRemoteSpec = (s) => /^[^/\\\\]+:/.test(s) && !/^[A-Za-z]:[\\\\/]/.test(s)
const applyTarDir = (baseDir, next) => (!next ? baseDir || '' : path.isAbsolute(next) || !baseDir ? next : path.join(baseDir, next))
const resolveTarOp = (tarDir, op) => (!tarDir || path.isAbsolute(op) ? op : path.join(tarDir, op))
function hasRecFlag(base, toks, cmdIdx) {
  if (REC_ALWAYS.has(base)) return true
  if (!REC_FLAG.has(base)) return false
  for (let i = cmdIdx + 1; i < toks.length; i += 1) {
    const t = toks[i]
    if (t === '--') break
    if (t === '--recursive' || t === '--archive' || (t.startsWith('-') && !t.startsWith('--') && /[rRa]/.test(t.slice(1)))) return true
  }
  return false
}
function extractRecOperands(base, toks, cmdIdx) {
  if (base === 'find') {
    const dirs = []
    for (let i = cmdIdx + 1; i < toks.length; i += 1) {
      const t = toks[i]
      if (/^(?:[0-9]*>>?|<|&>>?)$/.test(t)) { i += 1; continue }
      if (/^(?:[0-9]*>>?|<|&>>?)/.test(t)) continue
      if (dirs.length === 0 && (t === '-H' || t === '-L' || t === '-P' || t.startsWith('-O'))) continue
      if (dirs.length === 0 && t === '-D') { i += 1; continue }
      if (t.startsWith('-') || t === '!' || t === '(' || t === ')') break
      dirs.push({ target: t, allowMissing: false })
    }
    return dirs.length > 0 ? dirs : [{ target: '.', allowMissing: false }]
  }
  const pos = []
  let afterDD = false, hasPat = false, hasRef = false, targetDir, tarMode = 'other', tarDir
  const recordTarDir = (d) => { if (d) tarDir = applyTarDir(tarDir, d) }
  for (let i = cmdIdx + 1; i < toks.length; i += 1) {
    const t = toks[i]
    if (/^(?:[0-9]*>>?|<|&>>?)$/.test(t)) { i += 1; continue }
    if (/^(?:[0-9]*>>?|<|&>>?)/.test(t)) continue
    if (!afterDD && t === '--') { afterDD = true; continue }
    if (base === 'tar' && !afterDD && i === cmdIdx + 1 && !t.startsWith('-') && /^[a-zA-Z]+$/.test(t)) {
      if (/[cru]/.test(t)) tarMode = 'create'
      else if (t.includes('x')) tarMode = 'extract'
      for (const fc of t) {
        if (fc === 'f' && i + 1 < toks.length) i += 1
        else if (fc === 'C' && i + 1 < toks.length) recordTarDir(toks[++i])
      }
      continue
    }
    if (!afterDD && t.startsWith('-') && t !== '-') {
      if (t.startsWith('--target-directory=')) { targetDir = t.slice(19); continue }
      if (t.startsWith('--reference=')) { hasRef = true; continue }
      if (base === 'tar') {
        if (t === '--create' || t === '--append' || t === '--update') { tarMode = 'create'; continue }
        if (t === '--extract' || t === '--get') { tarMode = 'extract'; continue }
        if (t.startsWith('--directory=')) { recordTarDir(t.slice(12)); continue }
        if (t === '-C' || t === '--directory') { recordTarDir(toks[++i]); continue }
        if (!t.startsWith('--')) {
          const fl = t.slice(1)
          if (/[cru]/.test(fl)) tarMode = 'create'
          else if (fl.includes('x')) tarMode = 'extract'
          const cPos = fl.indexOf('C')
          if (cPos !== -1) { const att = fl.slice(cPos + 1); recordTarDir(att || toks[++i]); continue }
          if (fl.endsWith('f')) { i += 1; continue }
        }
      }
      if (SEARCH_CMDS.has(base) && (t === '-e' || t === '--regexp' || t === '-f' || t === '--file' || t.startsWith('--regexp=') || t.startsWith('--file=') || /^-[ef].+/.test(t))) hasPat = true
      if (!t.includes('=')) {
        if ((base === 'cp' || base === 'mv') && (t === '-t' || t === '--target-directory')) { targetDir = toks[++i]; continue }
        if (SEARCH_VAL_OPTS[base] && SEARCH_VAL_OPTS[base].has(t)) { i += 1; continue }
        if (COPY_VAL_OPTS[base] && COPY_VAL_OPTS[base].has(t)) { i += 1; continue }
      }
      continue
    }
    pos.push(base === 'tar' ? resolveTarOp(tarDir, t) : t)
  }
  if (base === 'tar') {
    if (tarMode === 'extract') {
      if (pos.length > 0) return pos.map((target) => ({ target, allowMissing: false }))
      return [{ target: tarDir || '.', allowMissing: false }]
    }
    return pos.map((target) => ({ target, allowMissing: false }))
  }
  if (SEARCH_CMDS.has(base)) {
    const paths = hasPat ? pos : pos.slice(1)
    return paths.length > 0 ? paths.map((target) => ({ target, allowMissing: false })) : [{ target: '.', allowMissing: false }]
  }
  if (COPY_MOVE_CMDS.has(base)) {
    const skipRemote = (p) => REMOTE_SPEC_CMDS.has(base) && isRemoteSpec(p)
    const out = []
    if (targetDir) {
      for (const p of pos) if (!skipRemote(p)) out.push({ target: p, allowMissing: false })
      if (!skipRemote(targetDir)) out.push({ target: targetDir, allowMissing: true })
      return out
    }
    if (pos.length >= 2) {
      for (let i = 0; i < pos.length - 1; i += 1) if (!skipRemote(pos[i])) out.push({ target: pos[i], allowMissing: false })
      const dest = pos[pos.length - 1]
      if (!skipRemote(dest)) out.push({ target: dest, allowMissing: true })
      return out
    }
    return pos.filter((p) => !skipRemote(p)).map((target) => ({ target, allowMissing: false }))
  }
  if (base === 'zip') return pos.map((target, idx) => ({ target, allowMissing: idx === 0 }))
  if (base === 'chmod' || base === 'chown') return (hasRef ? pos : pos.slice(1)).map((target) => ({ target, allowMissing: false }))
  return pos.map((target) => ({ target, allowMissing: false }))
}
`.trim()
