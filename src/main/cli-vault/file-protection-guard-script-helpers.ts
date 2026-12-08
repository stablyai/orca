export const GUARD_SCRIPT_SHELL_PARSER_SNIPPET = `
const lineContSkip = (s, i) => (s[i + 1] === '\\n' ? 1 : s[i + 1] === '\\r' && s[i + 2] === '\\n' ? 2 : 0)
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
  let cur = '', q = null, inWord = false, unreliable = false
  const flush = () => { out.push(cur); cur = ''; inWord = false }
  for (let i = 0; i < str.length; i += 1) {
    const ch = str[i], next = str[i + 1]
    if (q === "'") { if (ch === "'") q = null; cur += ch; continue }
    if (q === '"') {
      if (ch === '"') { q = null; cur += ch; continue }
      if (ch === '\\\\' && i + 1 < str.length) { const sk = lineContSkip(str, i); if (sk > 0) { i += sk; continue } cur += ch + str[++i]; continue }
      if (ch === '$' && next === '(') { const r = readParen(str, i + 2); if (!r) { unreliable = true; break } extra.push(r.body); i = r.end; continue }
      if (ch === '\`') { const r = readTick(str, i + 1); if (!r) { unreliable = true; break } extra.push(r.body); i = r.end; continue }
      cur += ch; continue
    }
    if (ch === '"' || ch === "'") { q = ch; inWord = true; cur += ch; continue }
    if (ch === '\\\\' && i + 1 < str.length) { const sk = lineContSkip(str, i); if (sk > 0) { i += sk; continue } inWord = true; cur += ch + str[++i]; continue }
    if (ch === '#' && !inWord) { while (i + 1 < str.length && str[i + 1] !== '\\n') i += 1; continue }
    if (ch === '$' && next === '(') { const r = readParen(str, i + 2); if (!r) { unreliable = true; break } extra.push(r.body); inWord = true; i = r.end; continue }
    if (ch === '\`') { const r = readTick(str, i + 1); if (!r) { unreliable = true; break } extra.push(r.body); inWord = true; i = r.end; continue }
    if ((ch === '&' && next === '&') || (ch === '|' && next === '|')) { flush(); i += 1; continue }
    if (ch === '&') { const prev = i > 0 ? str[i - 1] : ''; if (prev !== '>' && prev !== '<' && next !== '>') { flush(); continue } }
    if (ch === ';' || ch === '|' || ch === '\\n' || ch === '(' || ch === ')') { flush(); continue }
    if (ch === '{') {
      const tr = cur.trim(), ws = tr ? tr.split(/\\s+/) : []
      let wi = 0
      while (wi < ws.length && SHELL_KEYWORDS.has(ws[wi].toLowerCase())) wi += 1
      const isFn = wi < ws.length && ws[wi].toLowerCase() === 'function' && wi + 2 === ws.length
      const isCo = wi > 0 && ws[wi - 1].toLowerCase() === 'coproc' && wi + 1 === ws.length
      if (isFn || ((next === undefined || /\\s/.test(next)) && (wi === ws.length || isCo))) { flush(); continue }
    }
    if (ch === '}' && (cur.trim() === '' || /\\s$/.test(cur)) && (next === undefined || /[\\s;&|<>)]/.test(next))) { flush(); continue }
    inWord = !/\\s/.test(ch)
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
    if (q) {
      if (ch === q) q = null
      else if (ch === '\\\\' && q === '"' && i + 1 < seg.length) { const sk = lineContSkip(seg, i); if (sk > 0) i += sk; else cur += seg[++i] }
      else cur += ch
      continue
    }
    if (ch === '"' || ch === "'") { q = ch; inWord = true; continue }
    if (/\\s/.test(ch)) { if (cur) { tokens.push(cur); cur = '' } inWord = false; continue }
    if (ch === '#' && !inWord) break
    if (ch === '\\\\' && i + 1 < seg.length) { const sk = lineContSkip(seg, i); if (sk > 0) { i += sk; continue } inWord = true; cur += seg[++i]; continue }
    inWord = true
    cur += ch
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
  zip: new Set(['-x', '-i', '-b', '-n', '-t', '-tt', '-P', '-s'])
}
const TAR_VAL_OPTS = new Set('-f --file -C --directory -T --files-from -X --exclude-from --exclude -I --use-compress-program -b --blocking-factor --strip-components --strip --transform --xform --to-command -s'.split(' '))
const TAR_INDET_LONG = new Set('--transform --xform --files-from --absolute-names --one-top-level --wildcards --wildcards-match-slash --to-command'.split(' '))
const TAR_INDET_VAL_LONG = new Set('--transform --xform --files-from --to-command'.split(' '))
const isRemoteSpec = (s) => /^[^/\\\\]+:/.test(s) && !/^[A-Za-z]:[\\\\/]/.test(s)
const applyTarDir = (baseDir, next) => (!next ? baseDir || '' : path.isAbsolute(next) || !baseDir ? next : path.join(baseDir, next))
const resolveTarOp = (tarDir, op) => (!tarDir || path.isAbsolute(op) ? op : path.join(tarDir, op))
const normTarMember = (p) => p.replace(/\\\\/g, '/').replace(/^(?:\\.\\/)+/, '').replace(/\\/+$/, '')
function listTarEntries(archiveAbs) {
  let fd
  try {
    fd = fs.openSync(archiveAbs, 'r')
    if (!fs.fstatSync(fd).isFile()) return null
    const out = execFileSync('tar', ['-tf', '-'], { stdio: [fd, 'pipe', 'ignore'], timeout: 2000, maxBuffer: 1024 * 1024, encoding: 'utf8' })
    return out.split(/\\r?\\n/).map((l) => l.replace(/\\r$/, '')).filter((l) => l.length > 0)
  } catch { return null } finally { if (fd !== undefined) { try { fs.closeSync(fd) } catch {} } }
}
function resolveTarExtract(archive, tarDir, strip, indet, selections, cwd) {
  if (indet) return [{ target: tarDir || '.', allowMissing: false, denyReason: 'Blocked by Orca File Protection: tar extraction uses options whose output paths cannot be determined.' }]
  if (!archive || archive === '-') return [{ target: tarDir || '.', allowMissing: false, denyReason: 'Blocked by Orca File Protection: tar extraction archive could not be enumerated.' }]
  if (!path.isAbsolute(archive) && !cwd) return [{ target: archive, allowMissing: false, denyReason: 'Blocked by Orca File Protection: tar extraction archive cannot be verified because working directory is unknown.' }]
  const entries = listTarEntries(path.isAbsolute(archive) ? path.resolve(archive) : path.resolve(cwd, archive))
  if (!entries) return [{ target: archive, allowMissing: false, denyReason: 'Blocked by Orca File Protection: tar archive could not be inspected.' }]
  if (entries.length > 1500) return [{ target: archive, allowMissing: false, denyReason: 'Blocked by Orca File Protection: tar archive exceeds the 1500-entry inspection limit.' }]
  const sels = selections.map((s) => ({ norm: normTarMember(s.member), dir: s.dir, matched: false }))
  const out = [], seen = new Set()
  for (const entry of entries) {
    const ne = normTarMember(entry)
    let dirs = [tarDir]
    if (sels.length > 0) {
      const hits = sels.filter((s) => s.norm === '' || ne === s.norm || ne.startsWith(s.norm + '/'))
      if (hits.length === 0) continue
      for (const h of hits) h.matched = true
      dirs = hits.map((h) => h.dir)
    }
    const px = entry.replace(/\\\\/g, '/')
    if (px.startsWith('/') || /^[A-Za-z]:\\//.test(px) || px.split('/').includes('..')) {
      return [{ target: entry, allowMissing: false, denyReason: \`Blocked by Orca File Protection: tar archive contains unsafe path "\${entry}".\` }]
    }
    const parts = ne.split('/').filter(Boolean)
    if (parts.length === 0 || (strip > 0 && parts.length <= strip)) continue
    const rel = (strip > 0 ? parts.slice(strip) : parts).join('/')
    for (const d of dirs) {
      const target = resolveTarOp(d, rel)
      if (!seen.has(target)) { seen.add(target); out.push({ target, allowMissing: true }) }
    }
  }
  const miss = sels.find((s) => !s.matched)
  if (miss) return [{ target: miss.norm || '.', allowMissing: false, denyReason: \`Blocked by Orca File Protection: tar extraction member "\${miss.norm || '.'}" could not be verified in archive.\` }]
  return out
}
function extractTarOps(toks, cmdIdx, cwd) {
  const sels = []
  let afterDD = false, tarMode = 'other', tarDir, tarArchive, tarStrip = 0, indet = false
  const recordDir = (d) => { if (d) tarDir = applyTarDir(tarDir, d) }
  const recordStrip = (v) => { if (v !== undefined && /^\\d+$/.test(v)) tarStrip = Number(v); else indet = true }
  for (let i = cmdIdx + 1; i < toks.length; i += 1) {
    const t = toks[i]
    if (/^(?:[0-9]*>>?|<|&>>?)$/.test(t)) { i += 1; continue }
    if (/^(?:[0-9]*>>?|<|&>>?)/.test(t)) continue
    if (!afterDD && t === '--') { afterDD = true; continue }
    if (!afterDD && i === cmdIdx + 1 && !t.startsWith('-') && /^[a-zA-Z]+$/.test(t)) {
      if (/[cru]/.test(t)) tarMode = 'create'
      else if (t.includes('x')) tarMode = 'extract'
      for (const fc of t) {
        if (fc === 'f' && i + 1 < toks.length) tarArchive = toks[++i]
        else if (fc === 'C' && i + 1 < toks.length) recordDir(toks[++i])
        else if (fc === 'T' || fc === 's') { indet = true; if (i + 1 < toks.length) i += 1 }
        else if (fc === 'P') indet = true
      }
      continue
    }
    if (!afterDD && t.startsWith('-') && t !== '-') {
      const eq = t.indexOf('='), name = eq === -1 ? t : t.slice(0, eq), val = eq === -1 ? undefined : t.slice(eq + 1)
      if (name === '--create' || name === '--append' || name === '--update') tarMode = 'create'
      else if (name === '--extract' || name === '--get') tarMode = 'extract'
      else if (name === '-C' || name === '--directory') recordDir(val ?? toks[++i])
      else if (name === '-f' || name === '--file') tarArchive = val ?? toks[++i]
      else if (name === '--strip-components' || name === '--strip') recordStrip(val ?? toks[++i])
      else if (TAR_INDET_LONG.has(name)) { indet = true; if (eq === -1 && TAR_INDET_VAL_LONG.has(name)) i += 1 }
      else if (!t.startsWith('--')) {
        const fl = t.slice(1)
        for (let fi = 0; fi < fl.length; fi += 1) {
          const fc = fl[fi], rest = fl.slice(fi + 1)
          if (fc === 'c' || fc === 'r' || fc === 'u') tarMode = 'create'
          else if (fc === 'x') tarMode = 'extract'
          else if (fc === 'C') { recordDir(rest || toks[++i]); break }
          else if (fc === 'f') { tarArchive = rest || toks[++i]; break }
          else if (fc === 'T' || fc === 's') { indet = true; if (!rest) i += 1; break }
          else if (fc === 'P') indet = true
          else if (fc === 'X' || fc === 'I' || fc === 'b') { if (!rest) i += 1; break }
        }
      } else if (eq === -1 && TAR_VAL_OPTS.has(t)) i += 1
      continue
    }
    if (/[*?[\\]]/.test(t)) indet = true
    sels.push({ member: t, dir: tarDir })
  }
  if (tarMode === 'extract') return resolveTarExtract(tarArchive, tarDir, tarStrip, indet, sels, cwd)
  return sels.map((s) => ({ target: resolveTarOp(s.dir, s.member), allowMissing: false }))
}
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
function extractRecOperands(base, toks, cmdIdx, cwd) {
  if (base === 'tar') return extractTarOps(toks, cmdIdx, cwd)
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
  let afterDD = false, hasPat = false, hasRef = false, targetDir
  for (let i = cmdIdx + 1; i < toks.length; i += 1) {
    const t = toks[i]
    if (/^(?:[0-9]*>>?|<|&>>?)$/.test(t)) { i += 1; continue }
    if (/^(?:[0-9]*>>?|<|&>>?)/.test(t)) continue
    if (!afterDD && t === '--') { afterDD = true; continue }
    if (!afterDD && t.startsWith('-') && t !== '-') {
      if (t.startsWith('--target-directory=')) { targetDir = t.slice(19); continue }
      if (t.startsWith('--reference=')) { hasRef = true; continue }
      if (SEARCH_CMDS.has(base) && (t === '-e' || t === '--regexp' || t === '-f' || t === '--file' || t.startsWith('--regexp=') || t.startsWith('--file=') || /^-[ef].+/.test(t))) hasPat = true
      if (!t.includes('=')) {
        if ((base === 'cp' || base === 'mv') && (t === '-t' || t === '--target-directory')) { targetDir = toks[++i]; continue }
        if (SEARCH_VAL_OPTS[base] && SEARCH_VAL_OPTS[base].has(t)) { i += 1; continue }
        if (COPY_VAL_OPTS[base] && COPY_VAL_OPTS[base].has(t)) { i += 1; continue }
      }
      continue
    }
    pos.push(t)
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
