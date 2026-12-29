// #90531: capture and rewind of a WSL repo opened as \\wsl.localhost\<distro>\..., with the real service of one build, from Node on Windows.
// node run.mjs <main|pr> <lib.cjs> <first|rest|big>
import { spawnSync, spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import fsp from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
const [, , BUILD, LIB, PHASE] = process.argv, out = process.env.QA_OUT, D = process.env.QA_DISTRO || 'qarun', WIN = process.platform === 'win32'
mkdirSync(out, { recursive: true })
const log = (s) => { const l = `${new Date().toISOString().slice(11, 23)} [${BUILD}] ${s}`; console.log(l); appendFileSync(join(out, 'log.txt'), l + '\n') }
const verdict = (what, ok, more) => log(`VERDICT ${ok === null ? 'NO RESULT' : ok === 'info' ? 'INFO' : ok ? 'PASS' : 'FAIL'} ${BUILD} ${what} | ${JSON.stringify(more)}`)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms)), q = (s) => `'${s.replaceAll("'", `'\\''`)}'`
const env = Object.fromEntries(['SystemRoot', 'PATH', 'Path', 'SystemDrive', 'USERPROFILE'].filter((n) => process.env[n]).map((n) => [n, process.env[n]])); env.WSL_UTF8 = '1'
function sh(script, { ok = true, ms = 600000 } = {}) { const r = spawnSync('wsl.exe', ['-d', D, '-u', 'u', '--exec', 'bash', '-s'], { input: 'set -e\n' + script, encoding: 'utf8', timeout: ms, maxBuffer: 1e9, env, windowsHide: true }); if (ok && r.status !== 0) throw new Error(`SETUP exit ${r.status}: ${r.stderr.slice(-400)} | ${script.slice(0, 200)}`); return r.stdout }
const winGit = (cwd, ...a) => { const r = spawnSync('git.exe', a, { cwd, encoding: 'utf8', env }); if (r.status !== 0) throw new Error('SETUP git.exe ' + a[0] + ': ' + r.stderr); return r.stdout }
const unc = (p, host = 'wsl.localhost') => `\\\\${host}\\${D}${p.replaceAll('/', '\\')}`

// Which steps the scratch index went through; recorded only, the real call always runs.
let steps = []
for (const n of ['copyFile', 'utimes', 'rm', 'stat']) { const real = fsp[n]; fsp[n] = async function (...a) { const mine = a.slice(0, 2).map(String).some((x) => /orca-checkpoint-index-[0-9a-f-]+$/.test(x)); try { const r = await real.apply(this, a); if (mine) steps.push(n === 'stat' ? `stat ${r.mtimeMs}` : n === 'utimes' ? `utimes ${a[1]}` : n); return r } catch (e) { if (mine) steps.push(`${n} FAILED ${e.code}`); throw e } } }
// Where the clock file and the backup go, and which file calls fail there.
let scratch = [], onFailedRename = null
for (const n of ['mkdir', 'writeFile', 'rename', 'copyFile', 'open']) { const real = fsp[n]; fsp[n] = async function (...a) { const mine = a.slice(0, 2).map(String).find((x) => /orca-(rewind-backup|checkpoint-clock)/.test(x)); try { const r = await real.apply(this, a); if (mine) scratch.push(n === 'rename' ? `rename ${a[0]} -> ${a[1]}` : `${n} ${mine}`); return r } catch (e) { if (mine && n === 'rename') onFailedRename?.(String(a[0])); if (mine) scratch.push(`${n} FAILED ${e.code} errno ${e.errno}: ${String(e.message).slice(0, 260)}`); throw e } } }
const indexUse = () => { const c = steps.includes('copyFile'), u = steps.some((x) => /^utimes \d/.test(x)), rms = steps.filter((x) => x === 'rm').length; return !steps.some((x) => x.startsWith('copyFile')) ? 'not tried' : c && u && rms === 1 ? 'reused' : 'tried, not used' }
const short = (x) => (x.length > 6000 ? x.slice(0, 200) + ' [...] ' + x.slice(-600) : x)
// The distro calls of the build, and a hook on the one that removes links (its command line holds the tag).
const CP = createRequire(import.meta.url)('node:child_process'), realSpawn = CP.spawn; let distroCalls = [], onRemoval = null
CP.spawn = function (...a) { const c = realSpawn.apply(this, a), l = [a[0], ...(Array.isArray(a[1]) ? a[1] : [])].join(' '); if (/wsl/i.test(String(a[0]))) { const n = { removal: /orca-rewind-[0-9a-f]{8}/.test(l), t: Date.now(), ms: null }; distroCalls.push(n); c.once('exit', (code) => { n.ms = Date.now() - n.t; n.exit = code }); if (n.removal) onRemoval?.(c) } return c }
const { RewindCheckpointService, sqliteCheckpointStorage, turnCheckpointRef } = createRequire(import.meta.url)(LIB)

function chat(cwd, itemId = 'one', wslDistro = D) {
  const { storage } = sqliteCheckpointStorage(), warnings = [], w = (m, x) => warnings.push(short(`${m} ${x?.error?.message ?? ''} ${x?.error?.stderr ?? ''}`.trim()))
  const service = new RewindCheckpointService(storage, { warn: w, error: w }), id = { sessionId: `chat-${BUILD}`, itemId }
  return { warnings, service, id, storage, ref: turnCheckpointRef(id.sessionId, itemId), row: () => storage.read({ kind: 'lookup', ...id }),
    capture: async () => { steps = []; const t = performance.now(); await service.captureTurnBaseline({ ...id, cwd, wslDistro }); const ms = Math.round(performance.now() - t); return { ms, index: indexUse(), steps } },
    restore: async () => { const t = performance.now(), r = await service.restoreForRewind({ ...id, operationId: 'op', isWorkspaceBusy: async () => false }); return { ...r, ms: Math.round(performance.now() - t) } } }
}
const manifest = (p) => sh(`cd ${q(p)}; find . -name .git -prune -o -type f -printf '%P\\0' | sort -z | xargs -0 -r sha256sum`)
const status = (p) => sh(`cd ${q(p)}; git --no-optional-locks status --porcelain=v1 -uall`)
/** The tree plain Git makes of the folder's files, on a new index. */
const plainTree = (p) => sh(`cd ${q(p)}; export GIT_INDEX_FILE=/tmp/qa-oracle; rm -f $GIT_INDEX_FILE; git read-tree HEAD; git add -A . 2>/dev/null; git write-tree; rm -f $GIT_INDEX_FILE`).trim()
const savedTree = (p, ref) => sh(`cd ${q(p)}; git rev-parse ${q(ref + '^{tree}')}`, { ok: false }).trim()
const show = (p, ref, f) => sh(`cd ${q(p)}; git show ${q(`${ref}:${f}`)}`, { ok: false })
/** Scratch files of Orca that are still there. */
const leftovers = (repo) => [...sh(`{ ls -d /tmp/orca-* 2>/dev/null; find ${q(repo)}/.git -name 'orca-*' ! -name orca-checkpoint-indexes 2>/dev/null; } || true`).split('\n').filter(Boolean), ...readdirSync(tmpdir()).filter((x) => /^orca-(checkpoint|rewind)/.test(x)).map((x) => 'windows temp: ' + x)]

const sorted = (x) => x.trim().split('\n').sort().join('\n')
const PLACES = { home: `/home/u/qarw/${BUILD}`, 'mnt-c': `/mnt/c/qarw/${BUILD}` }
const make = (p) => sh(`rm -rf ${q(p)}; mkdir -p ${q(p)}/sub; cd ${q(p)}; git init -q -b main; git config user.name qa; git config user.email qa@example.invalid
printf 'data/\\n' > .gitignore; for d in . sub; do printf 'tracked\\n' > $d/a.txt; printf 'second\\n' > $d/b.txt; done; git add .; git commit -qm one`)

/** Case 5: the user's ignored file must survive a rewind after the agent renamed its folder. */
async function rewind(name, repo, work, cwd, { keepRow = false } = {}) {
  sh(`cd ${q(work)}; mkdir data; printf 'user row\\n' > data/user.db; printf 'edited by the user\\n' > b.txt`); await sleep(2500)
  const c = chat(cwd), was = status(work), cap = await c.capture(), row = await c.row(), now = status(work)
  sh(`cd ${q(work)}; mv data moved; printf 'agent\\n' > a.txt; printf 'agent\\n' > agent-new.txt`)
  if (keepRow) writeFileSync(join(out, `row-${keepRow}.json`), JSON.stringify(row))
  if (keepRow) return
  const r = await c.restore(), after = manifest(work)
  const file = (f) => sh(`cat ${q(work + '/' + f)} 2>/dev/null || printf GONE`).trim(), left = leftovers(repo)
  const f = { ok: r.ok === true, tracked: file('a.txt') === 'tracked', userEdit: file('b.txt') === 'edited by the user', agentFileGone: file('agent-new.txt') === 'GONE', userDb: file('moved/user.db') === 'user row' }
  const rest = { statusSame: was === now, gitCommonDir: row?.gitCommonDir, clock: row?.workspaceClockMs ?? null, noLeftovers: left.length === 0 }
  verdict(name, Object.values(f).every(Boolean) && rest.statusSame && rest.noLeftovers, { userFile: f.userDb ? 'KEPT' : 'DELETED', ...f, ...rest, row: row?.status, captureMs: cap.ms, index: cap.index, restore: r, left, warnings: c.warnings })
  if (!f.userDb || !f.ok) log('files after:\n' + after)
}
const ONLY = process.env.QA_ONLY && new RegExp(process.env.QA_ONLY)
const guarded = async (name, f) => { if (ONLY && !/warm-up/.test(name) && !ONLY.test(name)) return; if (PHASE === 'eight' && !/^(warm-up|case 8 home)$/.test(name)) return; try { await f() } catch (e) { verdict(name, null, String(e?.stack ?? e).slice(0, 700)) } }

const hold = spawn('wsl.exe', ['-d', D, '-u', 'u', '--exec', 'sleep', '7000'], { stdio: 'ignore', env, windowsHide: true })
await sleep(3000)
log(`node ${process.version}, ${sh('git --version; uname -r; id; grep " /mnt/c " /proc/self/mountinfo').trim().replaceAll('\n', ' | ')}`)

if (PHASE === 'first') {
  await guarded('case 1', async () => {
    const r = {}; for (const p of Object.values(PLACES)) make(p + '/c1')
    const at = { '/tmp': unc('/tmp'), 'home repo': unc(PLACES.home + '/c1'), 'home .git': unc(PLACES.home + '/c1/.git'), 'mnt-c repo': unc(PLACES['mnt-c'] + '/c1'), 'mnt-c .git': unc(PLACES['mnt-c'] + '/c1/.git'), 'windows temp': tmpdir(), 'same repo as C:': `C:\\qarw\\${BUILD}\\c1`, '/tmp by wsl$': unc('/tmp', 'wsl$'), 'home repo by wsl$': unc(PLACES.home + '/c1', 'wsl$') }
    for (const [k, p] of Object.entries(at)) r[k] = await fsp.stat(p, { bigint: true }).then((s) => String(s.dev), (e) => e.code)
    verdict('case 1 devices', 'info', { ...r, 'windows temp is': tmpdir().slice(0, 2), 'Linux dev': sh(`stat -c '%n %d' /tmp ${PLACES.home}/c1 ${PLACES['mnt-c']}/c1`).trim().split('\n') })
  })
  await guarded('case 2', async () => {
    sh('rm -rf /tmp/qa-c2; git init -q /tmp/qa-c2; cd /tmp/qa-c2; echo x > f; git add f'); const p = '/tmp/qa-c2/.git/index', want = Math.floor(Date.now() / 1000) - 3600
    await fsp.utimes(unc(p), want, want); const win = (await fsp.stat(unc(p))).mtimeMs, linux = sh(`stat -c '%Y %y' ${p}`).trim()
    verdict('case 2 file time over the share', win === want * 1000 && linux.startsWith(`${want} `), { want, windows: win / 1000, linux, clocks: { windows: Date.now(), distro: Number(sh('date +%s%3N')) } }); sh('rm -rf /tmp/qa-c2')
  })
  await guarded('warm-up', async () => { make('/home/u/qarw/warm'); sh('echo x > /home/u/qarw/warm/a.txt'); const c = chat(unc('/home/u/qarw/warm')), cap = await c.capture(); log(`warm-up capture ${JSON.stringify(cap)} ${JSON.stringify(await c.row())} ${c.warnings}`) })
  for (const [place, root] of Object.entries(PLACES)) await guarded(`case 5 ${place}`, async () => { const p = root + '/c5'; make(p); await rewind(`case 5 ${place}`, p, p, unc(p)) })
}

if (PHASE === 'rest' || PHASE === 'eight') {
  await guarded('warm-up', async () => { make('/home/u/qarw/warm'); sh('echo x > /home/u/qarw/warm/a.txt'); const cap = await chat(unc('/home/u/qarw/warm')).capture(); log(`warm-up capture ${cap.ms} ms`) })
  for (const [place, root] of Object.entries(PLACES)) {
    await guarded(`case 3 ${place}`, async () => {
      const p = root + '/c3'; make(p); sh(`cd ${q(p)}; printf 'edited\\n' > a.txt; printf 'staged\\n' > b.txt; git add b.txt; printf 'untracked\\n' > new.txt; sleep 2`)
      const was = status(p), idx = sh(`sha256sum ${q(p)}/.git/index`), want = plainTree(p), c = chat(unc(p)), cap = await c.capture(), row = await c.row(), now = status(p)
      const f = { commonDir: row?.gitCommonDir === p + '/.git', clock: typeof row?.workspaceClockMs === 'number', edited: show(p, c.ref, 'a.txt') === 'edited\n', staged: show(p, c.ref, 'b.txt') === 'staged\n', untracked: show(p, c.ref, 'new.txt') === 'untracked\n', treeAsPlainGit: savedTree(p, c.ref) === want, statusSame: was === now, userIndexUntouched: idx === sh(`sha256sum ${q(p)}/.git/index`) }, left = leftovers(p)
      verdict(`case 3 ${place}`, Object.values(f).every(Boolean) && !left.length, { ...f, index: cap.index, captureMs: cap.ms, steps: cap.steps, status: was, row, left, warnings: c.warnings })
    })
    await guarded(`case 4 ${place}`, async () => {
      const p = root + '/c4'; make(p); sh(`cd ${q(p)}; git config core.checkStat minimal; git config core.trustctime false; printf 'other\\n' > b.txt`)
      const same = sh(`cd ${q(p)}; for i in 1 2 3 4 5 6 7 8 9 10 11 12; do printf "a%03d\\n" $i > f.txt; sleep 1; while [ "$(date +%N | cut -c1)" != 0 ]; do :; done; printf "b%03d\\n" $i > f.txt; git add f.txt; git commit -qm $i f.txt; printf "c%03d\\n" $i > f.txt; x=$(stat -c %Y f.txt); y=$(stat -c %Y .git/index); [ $x = $y ] && { echo "same second after $i: $(stat -c %y f.txt) $(stat -c %y .git/index)"; break; }; done; cat f.txt`).trim().split('\n')
      if (!same[0].startsWith('same second')) return verdict(`case 4 ${place}`, null, 'edit and index never fell into one second')
      const c = chat(unc(p)), cap = await c.capture(), got = show(p, c.ref, 'f.txt').trim(), left = leftovers(p)
      verdict(`case 4 ${place}`, got === same[1] && !left.length, { onDisk: same[1], inCheckpoint: got, times: same[0], index: cap.index, steps: cap.steps, captureMs: cap.ms, left, warnings: c.warnings })
    })
    const six = { subfolder: (p) => [p + '/sub', p + '/sub'], 'linked worktree': (p) => { sh(`cd ${q(p)}; rm -rf ${q(p + '-wt')}; git worktree add -q ${q(p + '-wt')} -b wt`); return [p + '-wt', p + '-wt'] }, 'symlink to a subfolder': (p) => { sh(`rm -f ${q(p + '-link')}; ln -s ${q(p + '/sub')} ${q(p + '-link')}`); return [p + '/sub', p + '-link'] }, 'spaces and brackets': (p) => [p, p], 'wsl$': (p) => [p, p, 'wsl$'] }
    let n = 0; for (const [what, f] of Object.entries(six)) await guarded(`case 6 ${place} ${what}`, async () => { const p = `${root}/c6${what === 'spaces and brackets' ? ' my [repo] (1)' : '-' + ++n}`; make(p); const [work, cwd, host] = f(p); await rewind(`case 6 ${place} ${what}`, p, work, unc(cwd, host)) })
    if (place === 'mnt-c') await guarded('extra C: path with a distro', async () => { const p = root + '/cx'; make(p); await rewind('extra: chat folder is C:\\..., Git runs in the distro', p, p, `C:\\qarw\\${BUILD}\\cx`) })
    await guarded(`case 8 ${place}`, async () => {
      const p = root + '/c8'; make(p); sh(`cd ${q(p)}; printf '*.flt filter=qa\\n' > .gitattributes; printf 'filtered\\n' > z.flt; git config filter.qa.clean cat; git config filter.qa.smudge cat; git add .; git commit -qm flt; mkdir data; printf 'user row\\n' > data/user.db; printf 'edited by the user\\n' > b.txt; printf 'untracked of the user\\n' > mine.txt`); await sleep(2500)
      const before = manifest(p), c = chat(unc(p)), cap = await c.capture()
      sh(`cd ${q(p)}; mv data moved; printf 'agent\\n' > a.txt; rm b.txt; printf 'agent\\n' > z.flt; printf 'agent\\n' > agent-new.txt; rm -f /tmp/qa-smudge; printf 'cat a.txt b.txt >> /tmp/qa-smudge 2>&1\\nexit 1\\n' > /home/u/qa-smudge.sh; git config filter.qa.smudge 'sh /home/u/qa-smudge.sh'; git config filter.qa.required true`)
      const modes = () => sh(`cd ${q(p)}; stat -c '%a %U %n' .gitattributes a.txt b.txt z.flt agent-new.txt moved/user.db mine.txt 2>&1 || true`).trim().split('\n'), modesBefore = modes(), agent = manifest(p), r = await c.restore(), after = manifest(p), modesAfter = modes(), left = leftovers(p), halfway = sh('cat /tmp/qa-smudge 2>/dev/null; rm -f /tmp/qa-smudge', { ok: false })
      if (r.ok !== false || !halfway.includes('tracked')) verdict(`case 8 ${place} halfway`, null, { why: 'the rewind did not fail after its first file', r, halfway, warnings: c.warnings })
      else verdict(`case 8 ${place} rolled back`, after === agent && !r.partlyRestored && !left.length, { filesBack: after === agent, modesBack: modesBefore.join() === modesAfter.join(), modesAfter, reason: r.reason, seenWhenItFailed: halfway, restore: r, left, captureMs: cap.ms, warnings: c.warnings })
      if (after !== agent) log(`before the rewind:\n${agent}\nafter:\n${after}`)
      sh(`cd ${q(p)}; git config --remove-section filter.qa`); const r2 = await c.restore(), end = manifest(p), left2 = leftovers(p)
      verdict(`case 8 ${place} second try without the fault`, r2.ok === true && sorted(end) === sorted(before.replace('data/user.db', 'moved/user.db')) && !left2.length, { restore: r2, left: left2, before, end })
    })
    await guarded(`exclude ${place}`, async () => {
      const p = root + '/cex'; make(p); sh(`cd ${q(p)}; mkdir -p .git/info; printf 'notes.txt\\n' > .git/info/exclude; printf 'notes\\n' > notes.txt; printf 'edited by the user\\n' > b.txt`); await sleep(2500)
      const c = chat(unc(p)), cap = await c.capture(); sh(`cd ${q(p)}; : > .git/info/exclude; printf 'agent\\n' > a.txt`); const r = await c.restore(), left = leftovers(p), notes = sh(`cat ${q(p)}/notes.txt 2>/dev/null || printf DELETED`).trim()
      verdict(`extra ${place}: file ignored only by .git/info/exclude, which the agent empties`, r.ok === true && notes === 'notes' && !left.length, { userFile: notes === 'notes' ? 'KEPT' : notes, restore: r, captureMs: cap.ms, left, warnings: c.warnings })
    })
    for (const given of [D, null]) await guarded(`refs ${place} ${given}`, async () => {
      const p = `${root}/cref-${given}`; make(p); sh(`cd ${q(p)}; rm -rf ${q(p + '-wt')}; git worktree add -q ${q(p + '-wt')} -b wt; printf 'edited\\n' > ${q(p + '-wt')}/a.txt`)
      const c = chat(unc(p + '-wt'), 'one', given), cap = await c.capture(), refs = () => sh(`git -C ${q(p)} for-each-ref --format='%(refname)' refs/orca`).trim(), had = refs(); sh(`rm -rf ${q(p + '-wt')}`)
      const threw = await c.service['cleaner'].deleteSessionCheckpoints(c.id.sessionId).then(() => null, (e) => String(e).slice(0, 300)), now = refs()
      if (!had) return verdict(`extra ${place} refs`, null, { why: 'no ref was made', warnings: c.warnings }); verdict(`extra ${place}: refs of a deleted worktree are cleaned up (chat names the distro: ${given !== null})`, now === '' && !threw, { had, now, threw, captureMs: cap.ms, warnings: c.warnings })
    })
    for (const by of place === 'home' ? ['distro'] : ['distro', 'windows']) for (const crlf of by === 'distro' ? ['true'] : ['true', 'false']) await guarded(`case 9 ${place} ${by} ${crlf}`, async () => {
      const name = `case 9 ${place} autocrlf=${crlf}, index by ${by === 'distro' ? 'Git in the distro' : 'Git for Windows'}`, p = `${root}/c9-${by}-${crlf}`; make(p)
      const w = `C:\\qarw\\${BUILD}\\c9-${by}-${crlf}`, lines = "printf 'one\\r\\ntwo\\r\\n'"
      sh(`cd ${q(p)}; git config core.autocrlf ${crlf}; ${lines} > crlf.txt; ${lines} > same.txt; printf 'lf\\nonly\\n' > lf.txt${by === 'windows' ? '; rm .git/index' : '; git add . 2>/dev/null; git commit -qm crlf'}`)
      if (by === 'windows') { winGit(w, 'config', 'core.filemode', 'false'); winGit(w, 'add', '.'); winGit(w, 'commit', '-qm', 'crlf') }
      sh(`cd ${q(p)}; printf 'one\\r\\nTWO by the user\\r\\n' > crlf.txt; printf 'new\\r\\n' > new-crlf.txt; mkdir data; printf 'user row\\n' > data/user.db`); await sleep(2500)
      const before = manifest(p), was = status(p), want = plainTree(p), c = chat(unc(p)), cap = await c.capture(), row = await c.row(), now = status(p), tree = savedTree(p, c.ref), text = show(p, c.ref, 'crlf.txt')
      sh(`cd ${q(p)}; mv data moved; printf 'agent\\n' > crlf.txt; rm same.txt new-crlf.txt; printf 'agent\\n' > agent-new.txt`)
      const r = await c.restore(), end = manifest(p), left = leftovers(p), back = sorted(end) === sorted(before.replace('data/user.db', 'moved/user.db'))
      verdict(name, r.ok === true && back && was === now && text.replaceAll('\r', '') === 'one\nTWO by the user\n' && !left.length, { filesByteForByteBack: back, treeAsPlainGit: tree === want, savedText: text, statusSame: was === now, row: row?.status, index: cap.index, captureMs: cap.ms, restore: r, left, warnings: c.warnings }); if (!back) log(`before:\n${before}\nafter:\n${end}`)
    })
  }
  for (const [place, root] of Object.entries(PLACES)) await guarded(`case 7 ${place}`, async () => {
    const p = `${root.replace(BUILD, 'c7')}/repo`, file = join(out, `row-${place}.json`)
    if (BUILD === 'main') { make(p); await rewind('', p, p, unc(p), { keepRow: place }); log(`case 7 ${place}: checkpoint of main saved, ${readFileSync(file, 'utf8')}`); return }
    if (!existsSync(file)) return verdict(`case 7 ${place}`, null, 'no checkpoint of main'); const row = JSON.parse(readFileSync(file, 'utf8')); const { storage } = sqliteCheckpointStorage(); await storage.write({ kind: 'upsert', row })
    const warnings = [], w = (m, x) => warnings.push(`${m} ${x?.error?.message ?? ''}`), s = new RewindCheckpointService(storage, { warn: w, error: w }), r = await s.restoreForRewind({ sessionId: row.sessionId, itemId: row.itemId, operationId: 'op', isWorkspaceBusy: async () => false })
    verdict(`case 7 ${place}: checkpoint of main, rewound by the PR`, 'info', { userFile: sh(`cat ${q(p)}/moved/user.db 2>/dev/null || printf DELETED`).trim() === 'user row' ? 'KEPT' : 'DELETED', restore: r, clock: row.workspaceClockMs, gitCommonDir: row.gitCommonDir, agentFileGone: sh(`[ -e ${q(p)}/agent-new.txt ] && echo no || echo yes`).trim(), left: leftovers(p), warnings })
  })
}

// Is the drive reachable through the share, and what does a repo on another Linux mount do?
if (PHASE === 'mnt') {
  const LABEL = process.env.QA_LABEL ?? 'as is', say = async (p) => fsp.readdir(p).then((x) => `${x.length} names`, (e) => e.code), dev = (p) => fsp.stat(p, { bigint: true }).then((x) => String(x.dev), (e) => e.code), t = `/mnt/c/qarw/${BUILD}/m-${LABEL.replace(/\W/g, '')}`
  make(t); const r = { mnt: await say(unc('/mnt')), 'mnt/c': await say(unc('/mnt/c')), repo: await say(unc(t)), repoDev: await dev(unc(t)), tmpDev: await dev(unc('/tmp')), write: await fsp.writeFile(unc(t + '/w.txt'), 'x').then(() => 'ok', (e) => e.code), byWslDollar: await say(unc('/mnt/c', 'wsl$')) }
  sh(`rm -f ${q(t)}/w.txt`); verdict(`probe (${LABEL}): the drive through the share`, 'info', { ...r, shareUser: sh('id -un').trim(), defaultUser: spawnSync('wsl.exe', ['-d', D, '--exec', 'id', '-un'], { encoding: 'utf8', env }).stdout.trim(), admin: spawnSync('net.exe', ['session'], { env }).status === 0 })
  if (r.repo !== 'EPERM' && r.repo !== 'EACCES') await guarded(`case 5 mnt-c ${LABEL}`, () => rewind(`case 5 mnt-c (${LABEL})`, t, t, unc(t)))
  if (LABEL === 'as is') for (const m of ['tmpfs', 'ext4']) await guarded(`case 5 ${m}`, async () => { const at = `/srv/qa-${m}`, p = `${at}/${BUILD}`; spawnSync('wsl.exe', ['-d', D, '-u', 'root', '--exec', 'sh', '-c', `mountpoint -q ${at} || { mkdir -p ${at}; ${m === 'tmpfs' ? `mount -t tmpfs none ${at}` : `truncate -s 200M /srv/qa.img; mkfs.ext4 -q /srv/qa.img; mount -o loop /srv/qa.img ${at}`}; chown u:u ${at}; }`], { env }); if (!sh(`stat -f -c %T ${at}`).includes(m === 'ext4' ? 'ext' : m)) throw new Error('SETUP: not mounted'); make(p); log(`${m}: device over the share ${await dev(unc(p))}, in Linux ${sh(`stat -c %d /tmp ${p}`).trim().replace('\n', ' and ')}`); await rewind(`case 5 on a second Linux mount (${m})`, p, p, unc(p)) })
}

// A linked worktree on another Linux disk than its repo
if (PHASE === 'disk') {
  spawnSync('wsl.exe', ['-d', D, '-u', 'root', '--exec', 'sh', '-c', 'mountpoint -q /data || { mkdir -p /data; truncate -s 300M /srv/data.img; mkfs.ext4 -q /srv/data.img; mount -o loop /srv/data.img /data; chown u:u /data; }'], { env })
  log(`disks: ${sh(`stat -c '%n %d' /home /tmp /data; grep ' /data ' /proc/self/mountinfo`).trim().replaceAll('\n', ' | ')}`)
  const hashes = (p) => sh(`cd ${q(p)}; find . -name .git -prune -o \\( -type f -o -type l \\) -print | sort | while read -r f; do printf '%s %s ' "$f" "$(stat -c %a "$f")"; sha256sum < "$f"; done`)
  const one = async (name, repo, work, { user = '', agent, fails, back }) => {
    make(repo); if (work !== repo) sh(`cd ${q(repo)}; rm -rf ${q(work)}; git worktree prune; git worktree add -q ${q(work)} -b wt`); sh(`cd ${q(work)}; printf 'edited by the user\\n' > b.txt; ${user}`); await sleep(2500)
    if (!existsSync(unc(work) + '\\a.txt')) return verdict(name, null, 'SETUP: the share does not show this disk')
    const before = hashes(work), c = chat(unc(work)); scratch = []; const cap = await c.capture(), row = await c.row(); await sleep(300); sh(`cd ${q(work)}; ${agent}`); const left0 = hashes(work), r = await c.restore(), after = hashes(work), left = leftovers(repo), want = back ? back(before) : left0
    const f = { result: fails ? r.ok === false && r.reason === 'file-restore-failed' && !r.partlyRestored : r.ok === true, files: sorted(after) === sorted(want), noLeftovers: !left.length }
    verdict(name, Object.values(f).every(Boolean), { ...f, restore: r, devices: { repo: String((await fsp.stat(unc(repo), { bigint: true })).dev), worktree: String((await fsp.stat(unc(work), { bigint: true })).dev) }, clock: row?.workspaceClockMs ?? null, gitCommonDir: row?.gitCommonDir, scratch, left, captureMs: cap.ms, warnings: c.warnings })
    if (!f.files) log(`before the message:\n${before}as the agent left it:\n${left0}after the rewind:\n${after}`)
  }
  const edit = "printf 'agent\\n' > a.txt", add = "printf 'agent new\\n' > agent-new.txt", H = `/home/u/qarw/${BUILD}`, X = `/data/${BUILD}`
  await guarded('disk warm-up', async () => { make('/home/u/qarw/warm'); await chat(unc('/home/u/qarw/warm')).capture() })
  await guarded('disk A', () => one('disk A: repo in /home, worktree in /data, one edit and one new file', H + '/da', X + '-wta', { agent: `${edit}; ${add}`, fails: true }))
  await guarded('disk B', () => one('disk B: the same without a new file', H + '/db', X + '-wtb', { agent: edit, back: (x) => x }))
  await guarded('disk C', () => one('disk C: several edits, one deleted, one ignored file of the user', H + '/dc', X + '-wtc', { user: "mkdir data; printf 'user row\\n' > data/user.db", agent: `${edit}; printf 'agent\\n' > b.txt; printf 'agent\\n' > sub/a.txt; rm sub/b.txt; ${add}`, fails: true }))
  await guarded('disk C2', () => one('disk C, and the agent renames the ignored folder', H + '/dc2', X + '-wtc2', { user: "mkdir data; printf 'user row\\n' > data/user.db", agent: `${edit}; rm sub/b.txt; mv data moved; ${add}`, fails: true }))
  await guarded('disk D', () => one('disk D: repo entirely in /data, edit, delete, new file, renamed ignored folder', X + '-repo', X + '-repo', { user: "mkdir data; printf 'user row\\n' > data/user.db", agent: `${edit}; rm sub/b.txt; mv data moved; ${add}`, back: (x) => x.replace('./data/user.db', './moved/user.db') }))
}

// The part to repeat for a new head, and where a capture on /mnt/c spends its time: Git in the distro logs each call.
if (PHASE === 'again') {
  await guarded('warm-up', async () => { make('/home/u/qarw/warm'); sh('echo x > /home/u/qarw/warm/a.txt'); await chat(unc('/home/u/qarw/warm')).capture() })
  const root = PLACES.home; for (const [n, what, link] of [['r5', 'case 5 home'], ['r6', 'case 6 home symlink to a subfolder', 'in'], ['r7', 'home symlink to the repo root', 'root'], ['r8', 'home subfolder', 'sub'], ['r9', 'home through wsl$', 'dollar']]) await guarded(what, async () => { const p = `${root}/${n}`, work = link === 'in' || link === 'sub' ? p + '/sub' : p; make(p); if (link === 'in' || link === 'root') sh(`rm -f ${q(p + '-link')}; ln -s ${q(work)} ${q(p + '-link')}`); await rewind(`again: ${what}`, p, work, unc(link === 'in' || link === 'root' ? p + '-link' : work, link === 'dollar' ? 'wsl$' : undefined)) })
  await guarded('capture', async () => { const p = root + '/r3'; make(p); sh(`cd ${q(p)}; printf 'edited\\n' > a.txt; printf 'staged\\n' > b.txt; git add b.txt; printf 'untracked\\n' > new.txt; sleep 2`); const was = status(p), want = plainTree(p), c = chat(unc(p)), cap = await c.capture(), row = await c.row(), f = { tree: savedTree(p, c.ref) === want, commonDir: row?.gitCommonDir === p + '/.git', clock: typeof row?.workspaceClockMs === 'number', statusSame: status(p) === was, clean: !leftovers(p).length }; verdict('again: capture in /home', Object.values(f).every(Boolean), { ...f, index: cap.index, captureMs: cap.ms, warnings: c.warnings }) })
  const rootSh = (s) => spawnSync('wsl.exe', ['-d', D, '-u', 'root', '--exec', 'bash', '-s'], { input: s, encoding: 'utf8', env })
  rootSh(`mv /usr/bin/git /usr/bin/git.real; cat > /usr/bin/git <<'G'\n#!/bin/bash\ns=$EPOCHREALTIME; /usr/bin/git.real "$@"; c=$?; e=$EPOCHREALTIME; echo "$s $e $c $*" >> /tmp/qa-git.log; exit $c\nG\nchmod 755 /usr/bin/git`)
  try { for (const [what, base] of [['home', PLACES.home], ['mnt-c', PLACES['mnt-c']]]) for (const wt of [false, true]) await guarded(`time ${what}`, async () => {
    const p = `${base}/t${wt ? 'w' : 'p'}`, w = wt ? p + '-wt' : p; make(p); if (wt) sh(`cd ${q(p)}; rm -rf ${q(w)}; git worktree add -q ${q(w)} -b wt`); sh(`printf 'edited\\n' > ${q(w)}/b.txt; rm -f /tmp/qa-git.log`); await sleep(2500)
    const t0 = Date.now(), cap = await chat(unc(w)).capture(); await sleep(6000); const lines = sh('cat /tmp/qa-git.log').trim().split('\n').map((l) => { const [s, e, c, ...a] = l.split(' '); return `${Math.round(s * 1000 - t0)}+${Math.round((e - s) * 1000)}ms exit ${c} ${a.join(' ').replace(/-c \S+ /g, '').slice(0, 90)}` })
    log(`TIMES ${what} ${wt ? 'linked worktree' : 'ordinary repo'}: capture ${cap.ms} ms, index ${cap.index}, ${lines.length} Git calls (start+length)\n    ${lines.join('\n    ')}`) }) } finally { rootSh('mv -f /usr/bin/git.real /usr/bin/git') }
}

// Links that change their target, a checkpoint of main made through a link, and the linked worktree
if (PHASE === 'links') {
  const root = PLACES.home
  await guarded('warm-up', async () => { make('/home/u/qarw/warm'); sh('echo x > /home/u/qarw/warm/a.txt'); await chat(unc('/home/u/qarw/warm')).capture() })
  await guarded('worktree', async () => { const p = root + '/lw', w = p + '-wt'; make(p); sh(`cd ${q(p)}; rm -rf ${q(w)}; git worktree add -q ${q(w)} -b wt`); await rewind('links: linked worktree in /home', p, w, unc(w)) })
  for (const at of ['', '/sub']) for (const to of ['another repo', 'a copy of the repo with its .git', 'another worktree of the repo']) await guarded(`moved link ${at} ${to}`, async () => {
    const id = `${at ? 's' : 'r'}${to.replace(/\W/g, '').slice(0, 14)}`, p = `${root}/lm-${id}`, other = p + '-other', link = p + '-link', name = `links: link to ${at ? 'a subfolder' : 'the repo'}, then pointed to ${to}`
    make(p); sh(`rm -rf ${q(other)} ${q(link)}; ln -s ${q(p + at)} ${q(link)}; cd ${q(p + at)}; mkdir data; printf 'user row\\n' > data/user.db; printf 'edited by the user\\n' > b.txt`); await sleep(2500)
    const c = chat(unc(link)), cap = await c.capture(); sh(`cd ${q(p + at)}; mv data moved; printf 'agent\\n' > a.txt; printf 'agent\\n' > agent-new.txt`)
    if (to === 'another repo') make(other); else sh(to.startsWith('a copy') ? `cp -a ${q(p)} ${q(other)}` : `cd ${q(p)}; git worktree add -q ${q(other)} -b other`)
    sh(`cd ${q(other + at)}; mkdir -p keep; printf 'mine\\n' > a.txt; printf 'mine\\n' > only-here.txt; printf 'mine\\n' > keep/x.txt; ln -sfn ${q(other + at)} ${q(link)}`)
    const mine = manifest(other), first = manifest(p), r = await c.restore(), left = [...leftovers(p), ...(to.startsWith('another worktree') ? [] : leftovers(other))], same = manifest(other) === mine
    verdict(name, same && !left.length, { newTarget: same ? 'unchanged' : 'CHANGED', oldTarget: manifest(p) === first ? 'unchanged' : 'changed', restore: r, clock: (await c.row())?.workspaceClockMs ?? null, left, captureMs: cap.ms, warnings: c.warnings }); if (!same) log(`new target before:\n${mine}after:\n${manifest(other)}`)
  })
  for (const at of ['', '/sub']) await guarded(`old checkpoint ${at}`, async () => {
    const p = `${root.replace(BUILD, 'old')}/repo${at ? 's' : 'r'}`, key = at ? 'link-sub' : 'link-root', file = join(out, `row-${key}.json`), name = `links: checkpoint of main made through a link to ${at ? 'a subfolder' : 'the repo'}, rewound by the PR`
    if (BUILD === 'main') { make(p); sh(`rm -f ${q(p + '-link')}; ln -s ${q(p + at)} ${q(p + '-link')}`); await rewind('', p, p + at, unc(p + '-link'), { keepRow: key }); log(`saved: ${readFileSync(file, 'utf8')}`); return }
    const row = JSON.parse(readFileSync(file, 'utf8')), c = chat(row.cwd); await c.storage.write({ kind: 'upsert', row }); const r = await c.service.restoreForRewind({ sessionId: row.sessionId, itemId: row.itemId, operationId: 'op', isWorkspaceBusy: async () => false }), has = (f) => sh(`cat ${q(`${p}${at}/${f}`)} 2>/dev/null || printf GONE`).trim()
    verdict(name, has('moved/user.db') === 'user row', { userFile: has('moved/user.db') === 'user row' ? 'KEPT' : 'DELETED', restore: r, clockInRow: row.workspaceClockMs, tracked: has('a.txt'), agentFile: has('agent-new.txt'), left: leftovers(p), warnings: c.warnings })
  })
}

if (PHASE === 'more') {
  await guarded('warm-up', async () => { make('/home/u/qarw/warm'); sh('echo x > /home/u/qarw/warm/a.txt'); const cap = await chat(unc('/home/u/qarw/warm')).capture(); log(`warm-up capture ${cap.ms} ms`) })
  /** A Windows program that has the file open and lets others read it, but not write, rename or delete it. */
  const holdOpen = async (file) => { const p = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `$f=[IO.File]::Open('${file}','Open','Read','Read'); 'held'; [void][Console]::In.ReadLine(); $f.Dispose()`], { stdio: ['pipe', 'pipe', 'inherit'], env, windowsHide: true }); await new Promise((r, j) => { p.stdout.once('data', r); p.once('exit', () => j(new Error('SETUP holder ended'))) }); return () => new Promise((r) => { p.once('exit', r); p.stdin.end('\n') }) }
  for (const [place, root] of Object.entries(PLACES)) {
    for (const [what, folder, given] of [['subfolder', 'sub', D], ['subfolder', 'sub', null], ['linked worktree', 'wt', D], ['linked worktree', 'wt', null]]) await guarded(`case 10 ${place} ${what} ${given}`, async () => {
      const p = `${root}/c10-${folder}-${given}`, w = folder === 'sub' ? p + '/sub' : p + '-wt'; make(p); if (folder === 'wt') sh(`cd ${q(p)}; rm -rf ${q(w)}; git worktree add -q ${q(w)} -b wt`); sh(`printf 'edited\\n' > ${q(w)}/a.txt`)
      const c = chat(unc(w), 'one', given), cap = await c.capture(), row = await c.row(), refs = () => sh(`git -C ${q(p)} for-each-ref --format='%(refname)' refs/orca/checkpoints`).trim(), had = refs(); sh(`rm -rf ${q(w)}`)
      const threw = await c.service['cleaner'].deleteSessionCheckpoints(c.id.sessionId).then(() => null, (e) => String(e).slice(0, 300)), now = refs(), rowLeft = await c.row()
      verdict(`case 10 ${place} ${what} deleted, chat ${given ? 'names the distro' : 'has the distro only in its path'}`, had ? now === '' && !threw : null, { had, now, threw, rowLeft: rowLeft?.status ?? null, gitCommonDir: row?.gitCommonDir, captureMs: cap.ms, warnings: c.warnings })
    })
    await guarded(`case 11 ${place}`, async () => {
      const p = root + '/c11'; make(p); sh(`cd ${q(p)}; printf 'staged\\n' > sub/a.txt; git add sub/a.txt; printf 'edited by the user\\n' > b.txt; printf 'untracked\\n' > new.txt; mkdir data; printf 'user row\\n' > data/user.db`); await sleep(2500)
      const look = () => ({ status: sh(`cd ${q(p)}; git --no-optional-locks status --porcelain=v2`), index: sh(`sha256sum < ${q(p)}/.git/index`).slice(0, 64), indexTime: sh(`stat -c %y ${q(p)}/.git/index`).trim(), head: sh(`git -C ${q(p)} rev-parse HEAD; cat ${q(p)}/.git/HEAD`) })
      const c = chat(unc(p)), a = look(), cap = await c.capture(), b = look(); sh(`cd ${q(p)}; printf 'agent\\n' > a.txt; printf 'agent\\n' > sub/a.txt; printf 'agent\\n' > agent-new.txt`); const r = await c.restore(), e = look(), left = leftovers(p)
      const f = { statusSameAfterCapture: a.status === b.status, indexSameAfterCapture: a.index === b.index && a.indexTime === b.indexTime, rewindOk: r.ok === true, indexSameAfterRewind: a.index === e.index && a.indexTime === e.indexTime, headSame: a.head === e.head, statusBackAfterRewind: a.status === e.status }
      verdict(`case 11 ${place}`, Object.values(f).every(Boolean) && !left.length, { ...f, captureMs: cap.ms, restore: r, left, warnings: c.warnings }); if (a.status !== e.status) log(`status before:\n${a.status}after:\n${e.status}`)
    })
  }
  for (const [what, held] of [['the file the agent added', 'agent-new.txt'], ['a tracked file the agent changed', 'sub/b.txt'], ["the user's file in the renamed ignored folder", 'moved/user.db']]) await guarded(`case 12 ${held}`, async () => {
    const p = `${PLACES['mnt-c']}/c12-${held.replace(/\W/g, '')}`, file = `C:\\qarw\\${BUILD}\\c12-${held.replace(/\W/g, '')}\\${held.replaceAll('/', '\\')}`; make(p); sh(`cd ${q(p)}; mkdir data; printf 'user row\\n' > data/user.db; printf 'edited by the user\\n' > b.txt`); await sleep(2500)
    const before = manifest(p), c = chat(unc(p)), cap = await c.capture(); sh(`cd ${q(p)}; mv data moved; printf 'agent\\n' > a.txt; printf 'agent\\n' > sub/b.txt; printf 'agent\\n' > agent-new.txt`)
    const agent = manifest(p), release = await holdOpen(file), r = await c.restore(), after = manifest(p), left = leftovers(p); await release()
    const want = sorted(before.replace('data/user.db', 'moved/user.db')), end1 = r.ok ? sorted(after) === want : after === agent
    verdict(`case 12 open in a Windows program: ${what}`, end1 && (!left.length || Boolean(r.partlyRestored)), { result: r.ok ? 'rewound' : 'failed', files: r.ok ? (end1 ? 'as before the message' : 'NOT as before the message') : end1 ? 'rolled back' : 'NOT rolled back', restore: r, left, captureMs: cap.ms, warnings: c.warnings }); if (!end1) log(`before:\n${before}\nagent:\n${agent}\nafter:\n${after}`)
    if (!r.ok) { const r2 = await c.restore(), end = manifest(p); verdict(`case 12 again after it was closed: ${what}`, r2.ok === true && sorted(end) === want, { restore: r2, end, left: leftovers(p) }) }
  })
}

// #90597: a rewind that fails at one file, in a distro and in a plain Windows repo with Windows Git; then with a file held open on C:.
if (PHASE === 'fault') {
  const fs = await import('node:fs'), { createHash } = await import('node:crypto'), { dirname } = await import('node:path'), hash = (p) => createHash('sha256').update(readFileSync(p)).digest('hex')
  const walk = (d, rel = '') => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.name === '.git' && !rel ? [] : e.isDirectory() ? walk(join(d, e.name), rel + e.name + '/') : [rel + e.name]))
  const SIDES = {
    home: (n) => { const p = PLACES.home + '/' + n; return { cwd: unc(p), distro: D, linux: p, script: '/home/u/' + n + '.sh', seen: '/tmp/' + n + '.seen', real: (x) => unc(x), git: (...a) => sh('cd ' + q(p) + '; git ' + a.map(q).join(' ')) } },
    windows: (n) => { const p = 'C:\\qarw\\win-' + BUILD + '\\' + n; return { cwd: p, distro: null, linux: '/mnt/c/qarw/win-' + BUILD + '/' + n, script: 'C:/qarw/' + n + '.sh', seen: 'C:/qarw/' + n + '.seen', real: (x) => x, git: (...a) => winGit(p, ...a) } } }
  const put = (r, files) => { for (const [n, x] of Object.entries(files)) { const p = join(r.cwd, n); mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, x) } }
  const files = (r) => Object.fromEntries(walk(r.cwd).sort().map((n) => [n, hash(join(r.cwd, n))])), same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
  const differ = (a, b) => [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((n) => a[n] !== b[n]).map((n) => n + ': ' + (b[n] ? (a[n] ? 'other content' : 'extra') : 'MISSING'))
  const FLT = ['a0.flt', 'm.flt', 'z.flt'], start = (r) => {
    if (r.distro) make(r.linux); else { fs.rmSync(r.cwd, { recursive: true, force: true }); mkdirSync(r.cwd, { recursive: true }); r.git('init', '-q', '-b', 'main'); for (const [k, v] of [['user.name', 'qa'], ['user.email', 'qa@example.invalid'], ['core.autocrlf', 'false']]) r.git('config', k, v) }
    put(r, { '.gitignore': 'data/\n', '.gitattributes': '*.flt filter=qa\n', ...Object.fromEntries([...FLT, 'c.txt', 'p.txt', 'y.txt'].map((n) => [n, 'tracked ' + n + '\n'])) })
    r.git('config', 'filter.qa.clean', 'cat'); r.git('config', 'filter.qa.smudge', 'cat'); r.git('add', '.'); r.git('commit', '-qm', 'one')
    put(r, { 'data/user.db': 'user row\n', 'p.txt': 'edited by the user\n', 'mine.txt': 'untracked of the user\n' }) }
  const agentWork = (r, change) => { fs.renameSync(join(r.cwd, 'data'), join(r.cwd, 'moved')); put(r, Object.fromEntries([...change, 'c.txt', 'y.txt', 'agent-new.txt'].map((n) => [n, 'agent ' + n + '\n']))); fs.rmSync(join(r.cwd, 'p.txt')) }
  const goal = (before) => Object.fromEntries(Object.entries(before).map(([n, h]) => [n.replace('data/', 'moved/'), h]).sort(([a], [b]) => (a < b ? -1 : 1)))
  const backup = (r, res) => { const d = res.partlyRestored?.backupDir; if (!d) return null; const there = existsSync(d); return { there, hashes: there ? walk(d, '/').map((n) => hash(join(d, n))) : [] } }
  await guarded('warm-up', async () => { make('/home/u/qarw/warm'); sh('echo x > /home/u/qarw/warm/a.txt'); await chat(unc('/home/u/qarw/warm')).capture() })
  log('Git on Windows ' + winGit('C:\\', '--version').trim())
  for (const side of ['home', 'windows']) for (const [where, bad] of [['first', 'a0.flt'], ['middle', 'm.flt'], ['last', 'z.flt'], ['last, every .flt file changed', 'z.flt']]) await guarded('fault ' + side + ' ' + where, async () => {
    const name = 'fault: ' + side + ', the failing file is ' + where, all = where.includes('every'), r = SIDES[side]('f-' + bad.replace(/\W/g, '') + (all ? '-all' : '')); start(r); await sleep(2500)
    const before = files(r), c = chat(r.cwd, 'one', r.distro), cap = await c.capture(), ready = (await c.row())?.status; agentWork(r, all ? FLT : [bad]); fs.rmSync(r.real(r.seen), { force: true })
    // Notes which files are back already, then fails for this one file.
    writeFileSync(r.real(r.script), 'x=$(cat; echo .)\ncase "$x" in "tracked ' + bad + '"*) ;; *) printf "%s" "${x%.}"; exit 0;; esac\nfor f in ' + FLT.join(' ') + ' c.txt p.txt y.txt agent-new.txt; do echo "$f=$(cat $f 2>/dev/null || echo GONE)" >> ' + r.seen + '; done\nexit 1\n')
    r.git('config', 'filter.qa.smudge', 'sh ' + r.script); r.git('config', 'filter.qa.required', 'true')
    const agent = files(r), res = await c.restore(), after = files(r), left = leftovers(r.linux), kept = backup(r, res), seen = existsSync(r.real(r.seen)) ? readFileSync(r.real(r.seen), 'utf8').trim().split('\n') : []
    const more = { filesBack: same(agent, after), differ: differ(agent, after), restore: res, seenWhenItFailed: seen, left, backup: kept && { there: kept.there, files: kept.hashes.length }, capture: ready, captureMs: cap.ms, warnings: c.warnings }
    verdict(name, ready !== 'ready' || res.ok || !seen.length ? null : more.filesBack && !res.partlyRestored && !left.length && res.reason === 'file-restore-failed', more)
    r.git('config', '--remove-section', 'filter.qa'); const r2 = await c.restore(), end = files(r); verdict(name + ', second try without the fault', r2.ok === true && same(end, goal(before)), { restore: r2, differ: differ(goal(before), end), left: leftovers(r.linux) })
  })
  for (const side of ['home', 'windows']) await guarded('ordinary ' + side, async () => {
    const r = SIDES[side]('ord'); start(r); await sleep(2500); const before = files(r), c = chat(r.cwd, 'one', r.distro); await c.capture(); agentWork(r, FLT); const res = await c.restore(), end = files(r), left = leftovers(r.linux)
    verdict('fault: ' + side + ', an ordinary rewind without a fault', res.ok === true && same(end, goal(before)) && !left.length, { restore: res, differ: differ(goal(before), end), left, warnings: c.warnings })
  })
  // A Linux symlink to a folder outside the repo, which has files; the agent leaves it, edits behind it, or puts it in place of a tracked folder.
  for (const how of ['untouched', 'agent edits a file behind it', 'agent replaces a tracked folder by it']) for (const fails of [false, true]) await guarded('linked folder ' + how + fails, async () => {
    const n = 'lf' + how.length + (fails ? 'f' : ''), r = SIDES.home(n), p = r.linux, o = '/home/u/outside-' + n, swap = how.includes('replaces'); start(r)
    sh('rm -rf ' + o + '; mkdir -p ' + o + "; printf 'outside\\n' > " + o + "/x.txt; printf 'outside\\n' > " + o + '/only.txt; cd ' + q(p) + '; ' + (swap ? "mkdir dir; printf 'tracked\\n' > dir/x.txt; git add dir; git commit -qm dir" : 'ln -s ' + o + ' dir')); await sleep(2500)
    const all = (d) => sh('cd ' + q(d) + "; find . -name .git -prune -o -printf '%P %y %l\\n' | sort; find . -name .git -prune -o -type f -print0 | sort -z | xargs -0 -r sha256sum"), c = chat(r.cwd), before = all(p); await c.capture(); const ready = (await c.row())?.status
    sh('cd ' + q(p) + "; printf 'agent\\n' > c.txt; printf 'agent\\n' > m.flt; printf 'agent\\n' > agent-new.txt; " + (swap ? 'rm -rf dir; ln -s ' + o + ' dir' : how.includes('edits') ? "printf 'agent\\n' > dir/x.txt" : 'true'))
    if (fails) { writeFileSync(r.real(r.script), 'exit 1\n'); r.git('config', 'filter.qa.smudge', 'sh ' + r.script); r.git('config', 'filter.qa.required', 'true') }
    const agent = all(p), outside = all(o), res = await c.restore(), end = all(p), left = leftovers(p), outsideSame = all(o) === outside, right = end === (fails ? agent : before)
    verdict('fault: /home, linked folder, ' + how + (fails ? ', the rewind fails' : ''), ready !== 'ready' ? null : res.ok === !fails && right && outsideSame && !left.length && !res.partlyRestored, { restore: res, files: right ? 'right' : 'NOT right', outside: outsideSame ? 'unchanged' : 'CHANGED', left, capture: ready, warnings: c.warnings })
    if (!right) log('before:\n' + before + 'agent:\n' + agent + 'after:\n' + end)
  })
  const holdOpen = async (file, share) => { const p = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', "$f=[IO.File]::Open('" + file + "','Open','Read','" + share + "'); 'held'; [void][Console]::In.ReadLine(); $f.Dispose()"], { stdio: ['pipe', 'pipe', 'inherit'], env, windowsHide: true }); await new Promise((ok, no) => { p.stdout.once('data', ok); p.once('exit', () => no(new Error('SETUP holder ended'))) }); return () => new Promise((ok) => { p.once('exit', ok); p.stdin.end('\n') }) }
  // A folder junction from before the checkpoint; the agent adds a file through it.
  for (const where of ['inside', 'outside']) for (const fails of [false, 'filter', 'late']) await guarded('junction ' + where + fails, async () => {
    const n = 'j-' + where + (fails ? '-' + fails : ''), r = SIDES.windows(n), real = where === 'inside' ? join(r.cwd, 'real') : 'C:\\qarw\\win-' + BUILD + '\\out-' + n, d = join(r.cwd, 'd'), X = 'by the agent, through the junction\n'
    const tree = (dir, rel = '') => readdirSync(dir).sort().flatMap((e) => { if (e === '.git' && !rel) return []; const p = join(dir, e), st = fs.lstatSync(p); return st.isSymbolicLink() ? [rel + e + ' -> ' + fs.readlinkSync(p)] : st.isDirectory() ? tree(p, rel + e + '/') : [rel + e + ' ' + hash(p).slice(0, 12)] })
    const all = () => ({ repo: tree(r.cwd), ...(where === 'outside' ? { outside: tree(real) } : {}) }), git = () => Object.fromEntries([['clean -nd'], ['ls-files --others --exclude-standard'], ['status --porcelain']].map(([a]) => [a, r.git(...a.split(' ')).trim().split('\n')]))
    start(r); mkdirSync(real, { recursive: true }); writeFileSync(join(real, 'keep.txt'), 'there before\n'); if (where === 'inside') { r.git('add', 'real'); r.git('commit', '-qm', 'real') } fs.symlinkSync(real, d, 'junction'); await sleep(2500)
    const before = all(), gitBefore = git(), c = chat(r.cwd, 'one', null); await c.capture(); const ready = (await c.row())?.status, saved = r.git('ls-tree', '-r', '--name-only', c.ref).trim().split('\n')
    writeFileSync(join(d, 'x.txt'), X); put(r, { 'c.txt': 'agent\n', 'm.flt': 'agent\n', ...(fails === 'late' ? { 'zz-new.txt': 'agent\n' } : {}) }); const agent = all(), gitAgent = git()
    if (fails === 'filter') { writeFileSync(r.real(r.script), 'exit 1\n'); r.git('config', 'filter.qa.smudge', 'sh ' + r.script); r.git('config', 'filter.qa.required', 'true') }
    // Held open, so the rewind fails only after it has moved the new files before it, x.txt too.
    const release = fails === 'late' ? await holdOpen(join(r.cwd, 'zz-new.txt'), 'Read') : null; scratch = []; let res; try { res = await c.restore() } finally { await release?.() }
    const moves = scratch.filter((m) => /^rename/.test(m)), after = all(), left = leftovers(r.linux), kept = backup(r, res), wantX = createHash('sha256').update(X).digest('hex'), x = existsSync(join(real, 'x.txt')) ? (hash(join(real, 'x.txt')) === wantX ? 'in the folder' : 'OTHER CONTENT') : kept?.hashes.includes(wantX) ? 'only in the backup' : 'GONE'
    const keep = existsSync(join(real, 'keep.txt')) ? 'kept' : 'GONE', want = fails ? agent : before
    verdict('junction: real folder ' + where + ' the repo' + (fails === 'late' ? ', the rewind fails after it moved the new files' : fails ? ', the rewind fails in the filter' : ', the rewind succeeds'), ready !== 'ready' || res.ok === Boolean(fails) ? null : fails ? same(agent, after) && !res.partlyRestored && !left.length : 'info', { xTxt: x, keepTxt: keep, differ: [...new Set([...want.repo, ...after.repo, ...(want.outside ?? []), ...(after.outside ?? [])])].filter((e) => !(want.repo.includes(e) && after.repo.includes(e)) && !(want.outside?.includes(e) && after.outside.includes(e))), moves, asWanted: same(want, after), restore: res, backup: kept && { there: kept.there, files: kept.hashes.length }, left, capture: ready, warnings: c.warnings })
    log('junction ' + n + ' details ' + JSON.stringify({ gitBefore, inCheckpoint: saved, gitAgent, before, agent, after }, null, 1))
  })
  // As above, but between the failure and the put-back somebody points the junction to another folder of the repo.
  await guarded('junction insidelate turned', async () => {
    const r = SIDES.windows('j-turned'), real = join(r.cwd, 'real'), other = join(r.cwd, 'other'), d = join(r.cwd, 'd'), X = 'by the agent, through the junction\n'
    start(r); mkdirSync(real); mkdirSync(other); writeFileSync(join(real, 'keep.txt'), 'there before\n'); writeFileSync(join(other, 'keep.txt'), 'other\n'); r.git('add', 'real', 'other'); r.git('commit', '-qm', 'real'); fs.symlinkSync(real, d, 'junction'); await sleep(2500)
    const c = chat(r.cwd, 'one', null); await c.capture(); const ready = (await c.row())?.status; writeFileSync(join(d, 'x.txt'), X); put(r, { 'c.txt': 'agent\n', 'zz-new.txt': 'agent\n' })
    let turned = false; onFailedRename = (from) => { if (turned || !from.endsWith('zz-new.txt')) return; fs.rmdirSync(d); fs.symlinkSync(other, d, 'junction'); turned = true }
    const release = await holdOpen(join(r.cwd, 'zz-new.txt'), 'Read'); scratch = []; let res; try { res = await c.restore() } finally { onFailedRename = null; await release() }
    const moves = scratch.filter((m) => /^rename/.test(m)), kept = backup(r, res), wantX = createHash('sha256').update(X).digest('hex'), f = { inReal: readdirSync(real), inOther: readdirSync(other), inBackup: Boolean(kept?.hashes.includes(wantX)), partlyRestored: Boolean(res.partlyRestored) }
    verdict('junction: pointed to another folder before the put-back', ready !== 'ready' || !turned || !moves[0]?.includes('x.txt') ? null : f.inBackup && f.partlyRestored && f.inOther.join() === 'keep.txt', { ...f, turned, moves, restore: res, c: readFileSync(join(r.cwd, 'c.txt'), 'utf8'), warnings: c.warnings })
  })
  for (const share of ['Read', 'None', 'ReadWrite']) for (const [what, held] of [['the file the agent added', 'agent-new.txt'], ['a tracked file the agent changed', 'y.txt'], ["the user's file in the renamed ignored folder", 'moved/user.db']]) await guarded('held ' + share + ' ' + held, async () => {
    const name = 'held open, sharing ' + share + ': ' + what, r = SIDES.windows('h-' + share + '-' + held.replace(/\W/g, '')); start(r); await sleep(2500)
    const before = files(r), c = chat(r.cwd, 'one', null), cap = await c.capture(), ready = (await c.row())?.status; agentWork(r, FLT)
    const agent = files(r), release = await holdOpen(join(r.cwd, held), share); let res; try { res = await c.restore() } finally { await release() }
    const after = files(r), left = leftovers(r.linux), kept = backup(r, res), want = res.ok ? goal(before) : agent, lost = res.ok ? [] : Object.keys(agent).filter((n) => after[n] !== agent[n] && !kept?.hashes.includes(agent[n]))
    verdict(name, ready !== 'ready' ? null : same(want, after) ? !left.length || Boolean(res.partlyRestored) : Boolean(!res.ok && kept?.there && !lost.length), { result: res.ok ? 'rewound' : 'failed', files: same(want, after) ? (res.ok ? 'as before the message' : 'as the agent left them') : 'NOT as wanted', differ: differ(want, after), inNeitherFolderNorBackup: lost, restore: res, backup: kept && { there: kept.there, files: kept.hashes.length }, left, capture: ready, captureMs: cap.ms, warnings: c.warnings })
    if (!res.ok) { const r2 = await c.restore(), end = files(r); verdict(name + ', again after it was closed', r2.ok === true && same(end, goal(before)), { restore: r2, differ: differ(goal(before), end), left: leftovers(r.linux) }) }
  })
}

// #91079: a backup that is kept names the files in it.
if (PHASE === 'blist') {
  await guarded('warm-up', async () => { make('/home/u/qarw/warm'); sh('echo x > /home/u/qarw/warm/a.txt'); await chat(unc('/home/u/qarw/warm')).capture() })
  const fs = await import('node:fs'), { createHash } = await import('node:crypto'), H = (f) => createHash('sha256').update(readFileSync(f)).digest('hex').slice(0, 12)
  const check = (name, res, agent, show) => {
    const dir = res.partlyRestored?.backupDir, inside = dir && existsSync(dir) ? readdirSync(dir).sort() : [], list = inside.includes('files.txt') ? readFileSync(join(dir, 'files.txt'), 'utf8') : null, lines = (list ?? '').split('\n').filter(Boolean), blobs = inside.filter((x) => x !== 'files.txt'), wrong = [], paths = Object.keys(agent)
    for (const b of blobs) { const l = lines.find((x) => x.startsWith(b + ': ')), rel = l && paths.find((x) => show(x) === l.slice(b.length + 2)); if (!l) wrong.push(b + ' has no line'); else if (!rel) wrong.push('no such file in the project: ' + l); else if (H(join(dir, b)) !== agent[rel]) wrong.push('other content: ' + l) }
    for (const l of lines) if (!l.startsWith('(link') && !blobs.some((b) => l.startsWith(b + ': '))) wrong.push('names no file: ' + l)
    verdict(name, !dir || !blobs.length ? null : list !== null && !wrong.length, { restore: res, inside, list, wrong })
  }
  await guarded('blist home', async () => {
    const p = PLACES.home + '/bl'; make(p); sh(`cd ${p}; printf '*.flt filter=qa\n' > .gitattributes; echo tracked > z.flt; git config filter.qa.clean cat; git config filter.qa.smudge cat; ln -s sub tl; git add .; git commit -qm two; sleep 2.3`); const c = chat(unc(p)); await c.capture()
    sh(`cd ${p}; echo 'agent a' > a.txt; echo 'agent b' > sub/b.txt; echo 'agent z' > z.flt; echo 'agent new' > agent-new.txt; mkdir 'new dir'; echo 'agent ü' > 'new dir/ü 1.txt'; rm tl; echo 'exit 1' > /home/u/bl.sh; git config filter.qa.smudge 'sh /home/u/bl.sh'; git config filter.qa.required true`)
    const agent = Object.fromEntries(sh(`cd ${p}; find . -name .git -prune -o -type f -print0 | xargs -0 sha256sum`).trim().split('\n').map((l) => [l.slice(68), l.slice(0, 12)])), res = await c.restore(); check('kept backup in /home: files.txt names every file', res, agent, (x) => unc(p + '/' + x))
  })
  await guarded('blist windows', async () => {
    const p = 'C:\\qarw\\win-' + BUILD + '\\bl', real = join(p, 'real'), other = join(p, 'other'), d = join(p, 'd'); fs.rmSync(p, { recursive: true, force: true }); mkdirSync(real, { recursive: true }); mkdirSync(other); winGit(p, 'init', '-q', '-b', 'main'); for (const [k, v] of [['user.name', 'qa'], ['user.email', 'qa@example.invalid'], ['core.autocrlf', 'false']]) winGit(p, 'config', k, v)
    for (const f of ['c.txt', 'real\\keep.txt', 'other\\keep.txt', 'other\\y.txt']) writeFileSync(join(p, f), 'tracked ' + f + '\n'); winGit(p, 'add', '.'); winGit(p, 'commit', '-qm', 'one'); fs.symlinkSync(real, d, 'junction'); await sleep(2500)
    const c = chat(p, 'one', null); await c.capture(); for (const [f, t] of [['d\\x 1.txt', 'agent x'], ['c.txt', 'agent c'], ['other\\y.txt', 'agent y'], ['zz-new.txt', 'agent zz']]) writeFileSync(join(p, f), t + '\n')
    const agent = {}, walk = (rel) => { for (const e of readdirSync(join(p, rel), { withFileTypes: true })) { const x = rel ? rel + '\\' + e.name : e.name; if (e.name === '.git') continue; if (e.isDirectory() || e.isSymbolicLink()) walk(x); else agent[x] = H(join(p, x)) } }; walk('')
    let turned = false; onFailedRename = (from) => { if (turned || !from.endsWith('zz-new.txt')) return; fs.rmdirSync(d); fs.symlinkSync(other, d, 'junction'); turned = true }
    const h = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', "$f=[IO.File]::Open('" + join(p, 'zz-new.txt') + "','Open','Read','Read'); 'held'; [void][Console]::In.ReadLine(); $f.Dispose()"], { stdio: ['pipe', 'pipe', 'inherit'], env, windowsHide: true }); await new Promise((ok, no) => { h.stdout.once('data', ok); h.once('exit', () => no(new Error('SETUP holder ended'))) })
    let res; try { res = await c.restore() } finally { onFailedRename = null; h.stdin.end('\n') } log('junction turned ' + turned); check('kept backup on C:: files.txt names every file', res, agent, (x) => join(p, x))
  })
}

// #90531: links whose folder is written down at the checkpoint, and the other ways to spell a folder.
// Links of the agent and of the user, of each kind, through a whole rewind. The folder must be as before the message, or, after a failed rewind, as the agent left it.
if (PHASE === 'kinds') {
  await guarded('warm-up', async () => { make('/home/u/qarw/warm'); sh('echo x > /home/u/qarw/warm/a.txt'); await chat(unc('/home/u/qarw/warm')).capture() })
  const p = PLACES.home + '/kinds', o = '/home/u/outside-kinds', KINDS = { 'folder in the repo': 'other', 'folder outside': o, 'file in the repo': 'other/a.txt', 'file outside': o + '/x.txt', nothing: 'nowhere', itself: 'SELF' }
  // [before the checkpoint, what the agent does]; LN name = the link of this kind
  const DO = { 'agent adds it': ['true', 'LN new-link'], 'agent adds it in a new folder': ['true', 'mkdir nd; LN nd/l'], 'agent puts it in place of a tracked file': ['true', 'rm a.txt; LN a.txt'], 'agent puts it in place of a tracked folder': ['true', 'rm -r sub; LN sub'], 'tracked link, agent deletes it': ['LN tl; git add tl; git commit -qm tl', 'rm tl'], 'tracked link, agent points it elsewhere': ['LN tl; git add tl; git commit -qm tl', 'ln -sfn other/b.txt tl'], 'tracked link, agent puts a file there': ['LN tl; git add tl; git commit -qm tl', 'rm tl; echo agent-in-place-of-the-link > tl'], "user's untracked link, untouched": ['LN ul', 'true'], "user's untracked link, agent deletes it": ['LN ul', 'rm ul'], "user's ignored link, untouched": ['mkdir data; LN data/l', 'true'],
    // Without any link; the third value is all the agent does.
    'plain project, agent adds a file': ['true', 'true', 'echo agent > agent-new.txt'], 'plain project, agent changes a file': ['true', 'true', 'echo agent > b.txt; echo agent > z.flt'], 'plain project, agent adds, changes and deletes': ['true', 'mkdir nd; echo agent > nd/n.txt; rm other/a.txt'] }
  // The project opened by the older share name, or by a drive letter. No build takes a checkpoint through a letter, so there a real row made through the share gets the letter's spelling.
  const VIA = process.env.QA_VIA, cwdOf = VIA === 'wsl$' ? unc(p, 'wsl$') : unc(p), Z = 'Z:\\home\\u\\qarw\\' + BUILD + '\\kinds'
  if (VIA === 'letter') { const m = spawnSync('net.exe', ['use', 'Z:', '\\\\wsl.localhost\\' + D, '/persistent:no'], { encoding: 'utf8', env }); log('map Z: ' + m.status + ' ' + (m.stdout + m.stderr).trim()) }
  const respell = async (c) => { const row = await c.row(); await c.storage.write({ kind: 'upsert', row: { ...row, cwd: Z, wslDistro: null, gitCommonDir: Z + '\\.git' } }); const now = await c.row(); if (now.cwd !== Z || !existsSync(Z + '\\a.txt')) throw new Error('SETUP: letter'); log('constructed row ' + JSON.stringify(now)) }
  for (const [what, [first, agentDoes, only]] of Object.entries(DO)) for (const [kind, target] of Object.entries(KINDS)) for (const fails of [false, true]) {
    const name = `links: ${what}, to ${kind}${fails ? ', the rewind fails' : ''}`; await guarded(name, async () => {
      const ln = (s) => s.replace(/LN (\S+)/g, (_, n) => `ln -s '${target === 'SELF' ? n.split('/').at(-1) : target}' ${n}`)
      make(p); sh(`rm -rf ${o}; mkdir ${o}; echo out > ${o}/x.txt; cd ${p}; mkdir other; echo a > other/a.txt; echo b > other/b.txt; printf '*.flt filter=qa\\n' > .gitattributes; echo tracked > z.flt; git config filter.qa.clean cat; git config filter.qa.smudge cat; git add .; git commit -qm two; ${ln(first)}; echo mine > mine.txt; sleep 2.2`)
      const all = (d) => sh(`cd ${d}; find . -name .git -prune -o -printf '%P %y %l\\n' | sort; find . -name .git -prune -o -type f -print0 | sort -z | xargs -0 -r sha256sum`), c = chat(cwdOf), before = all(p), outside = all(o); await c.capture(); const ready = (await c.row())?.status; if (VIA === 'letter' && ready === 'ready') await respell(c)
      sh(`cd ${p}; ${only ?? 'echo agent > b.txt; echo agent > z.flt; echo agent > agent-new.txt'}; ${ln(agentDoes)}${fails ? "; echo 'exit 1' > /home/u/kinds.sh; git config filter.qa.smudge 'sh /home/u/kinds.sh'; git config filter.qa.required true" : ''}`)
      const agent = all(p), res = await c.restore(), end = all(p), want = fails ? agent : before, left = leftovers(p), a = new Set(want.split('\n')), b = new Set(end.split('\n')), differ = [...[...a].filter((x) => !b.has(x)).map((x) => 'missing ' + x), ...[...b].filter((x) => !a.has(x)).map((x) => 'extra ' + x)]
      // Known limit: Windows cannot make a Linux link, so after a failed rewind a link of the agent may be missing (or its place taken) if the user is told and the backup is kept.
      const goneLinks = differ.map((x) => /^missing (.+) l /.exec(x)?.[1]).filter(Boolean), dir = res.partlyRestored?.backupDir, kept = dir ? existsSync(dir) : null, limit = fails && goneLinks.length > 0 && kept === true && differ.every((x) => goneLinks.some((g) => x.startsWith('missing ' + g + ' l ') || x.startsWith('extra ' + g + ' ') || x.startsWith('extra ' + g + '/') || x.endsWith('  ./' + g) || x.includes('  ./' + g + '/')))
      // Is every file of the agent still somewhere: in the folder, or by content in the kept backup?
      const hashes = (x) => sh(`cd ${x} && find . -name .git -prune -o -type f -print0 | sort -z | xargs -0 -r sha256sum`).trim().split('\n').filter(Boolean).map((l) => l.split(/\s+/)), linuxDir = dir?.replace(/^\\\\[^\\]+\\[^\\]+/, '').replaceAll('\\', '/'), inBackup = linuxDir ? hashes(linuxDir) : [], here = new Set(end.split('\n')), notBack = fails ? agent.split('\n').filter((l) => /^[0-9a-f]{64} /.test(l) && !here.has(l)).map((l) => l.split(/\s+/)) : []
      if (fails) { log('  ' + JSON.stringify({ filesNotPutBack: notBack.map(([h, f]) => [f, h.slice(0, 12), inBackup.some(([b]) => b === h) ? 'IN THE BACKUP' : 'NOWHERE']), backup: inBackup.map(([h, f]) => [f, h.slice(0, 12)]), dir: linuxDir ?? null })); if (/puts a file/.test(what) && linuxDir) log('  the text in the backup: ' + sh(`grep -rl agent-in-place-of-the-link ${linuxDir} | sed 's#.*/##' || true`).trim()); if (notBack.some(([h]) => !inBackup.some(([b]) => b === h))) verdict(name + ': FILE LOST', false, { notBack, inBackup }) }
      const refused = VIA === 'letter' && !res.ok && !res.partlyRestored && end === agent && !left.length
      verdict(name + (VIA ? ` [opened by ${VIA}]` : '') + (limit ? ' (known limit)' : '') + (refused ? ' (refused, nothing changed)' : ''), refused && all(o) === outside ? true : ready !== 'ready' ? null : all(o) !== outside ? false : limit || (res.ok === !fails && !differ.length && !left.length && !res.partlyRestored), { limit, backupKept: kept, restore: res, differ: differ.slice(0, 8), asTheAgentLeftIt: end === agent, outside: all(o) === outside ? 'unchanged' : 'CHANGED', left, capture: ready, warnings: c.warnings })
    })
  }
}
// #90799: a folder Git cannot read while the checkpoint is taken, or during the rewind. The distro's user is not root.
if (PHASE === 'modes') {
  await guarded('warm-up', async () => { log('user ' + sh('id -un; id -u').trim().replace('\n', ' ')); make('/home/u/qarw/warm'); sh('echo x > /home/u/qarw/warm/a.txt'); await chat(unc('/home/u/qarw/warm')).capture() })
  const R = PLACES.home, tree = (p) => sh(`cd ${p}; find . -name .git -prune -o -type f -print0 | sort -z | xargs -0 -r sha256sum`), cat = (p, f) => sh(`cat ${p}/${f} 2>&1 || true`).trim(), said = (p) => sh(`cd ${p}; for c in 'status --porcelain' 'diff-files --name-only' 'add -A -n .'; do echo "== git $c"; git $c 2>&1 || echo "exit $?"; done`).trim()
  const setup = (n) => { const p = `${R}/m-${n}`; sh(`[ ! -d ${p} ] || chmod -R u+rwX ${p}`); make(p); sh(`cd ${p}; mkdir d; echo tracked > d/f; git add .; git commit -qm d; echo 'edited by the user' > d/f; sleep 2.2`); return p }
  for (const mode of ['000', '444']) await guarded(`tracked ${mode}`, async () => {
    const p = setup(mode), c = chat(unc(p)); sh(`chmod ${mode} ${p}/d`); const git = said(p); await c.capture(); const row = (await c.row())?.status ?? 'missing'; sh(`chmod 755 ${p}/d; echo agent > ${p}/a.txt`); const r = await c.restore(), f = cat(p, 'd/f'), left = leftovers(p)
    verdict(`modes: tracked folder, chmod ${mode} while the checkpoint is taken`, f === 'edited by the user' && r.reason === 'checkpoint-unavailable' && !left.length, { userEdit: f, a: cat(p, 'a.txt'), row, restore: r, left, git, warnings: c.warnings })
  })
  await guarded('untracked 000', async () => {
    const p = setup('u'), c = chat(unc(p)); sh(`cd ${p}; mkdir u; echo 'of the user' > u/mine; sleep 2.2; chmod 000 u`); const git = said(p); await c.capture(); const row = (await c.row())?.status ?? 'missing'; sh(`cd ${p}; chmod 755 u; chmod 600 u/mine; echo agent > a.txt`); const r = await c.restore(), f = cat(p, 'u/mine'), left = leftovers(p)
    verdict('modes: untracked folder of the user, chmod 000 while the checkpoint is taken', f === 'of the user' && row === 'ready' && r.ok === true && r.keptFilesOfUnknownAge === true && cat(p, 'a.txt') === 'tracked' && !left.length, { userFile: f, a: cat(p, 'a.txt'), row, restore: r, left, git, warnings: c.warnings })
  })
  await guarded('untracked 000 still closed', async () => {
    const p = setup('u2'), c = chat(unc(p)); sh(`cd ${p}; mkdir u; echo 'of the user' > u/mine; sleep 2.2; chmod 000 u`); await c.capture(); const row = (await c.row())?.status ?? 'missing'; sh(`cd ${p}; echo agent > a.txt`); const r = await c.restore(), mode = sh(`stat -c %a ${p}/u`).trim(); sh(`chmod 755 ${p}/u`); const f = cat(p, 'u/mine'), left = leftovers(p)
    verdict('modes: 3b untracked folder closed at the message and still at the rewind', f === 'of the user' && mode === '0' && row === 'ready' && r.ok === true && !r.keptFilesOfUnknownAge && cat(p, 'a.txt') === 'tracked' && !left.length, { userFile: f, mode, a: cat(p, 'a.txt'), row, restore: r, left, warnings: c.warnings })
  })
  await guarded('closed folder in an untracked one', async () => {
    const p = setup('uv'), c = chat(unc(p)); sh(`cd ${p}; mkdir -p u/v; echo 'of the user' > u/v/mine; echo open > u/open; sleep 2.2; chmod 000 u/v`); const git = said(p); await c.capture(); const row = (await c.row())?.status ?? 'missing'; sh(`cd ${p}; echo agent > u/new.txt; echo agent > a.txt`); const r = await c.restore(), mode = sh(`stat -c %a ${p}/u/v`).trim(); sh(`chmod 755 ${p}/u/v`); const f = cat(p, 'u/v/mine'), gone = sh(`[ -e ${p}/u/new.txt ] && echo there || echo gone`).trim(), left = leftovers(p)
    verdict('modes: 3e closed u/v in an untracked u, the agent adds u/new.txt', f === 'of the user' && mode === '0' && gone === 'gone' && cat(p, 'u/open') === 'open' && row === 'ready' && r.ok === true && cat(p, 'a.txt') === 'tracked' && !left.length, { userFile: f, mode, agentFile: gone, open: cat(p, 'u/open'), a: cat(p, 'a.txt'), row, restore: r, left, git, warnings: c.warnings })
  })
  // The folder belongs to root and is not ignored, before the message and through the rewind.
  for (const ignored of [false, true]) await guarded('root folder' + (ignored ? ' ignored' : ''), async () => {
    const p = setup(ignored ? 'rooti' : 'root'), S = ignored ? 'data' : 'srv', asRoot = (x) => { const r = spawnSync('wsl.exe', ['-d', D, '-u', 'root', '--exec', 'bash', '-s'], { input: 'set -e\n' + x, encoding: 'utf8', env, windowsHide: true }); if (r.status !== 0) throw new Error('SETUP root: ' + r.stderr.slice(-300)); return r.stdout.trim() }
    if (ignored) sh(`cd ${p}; echo 'data/*' > .gitignore; git add .gitignore; git commit -qm ignore`); asRoot(`rm -rf ${p}/${S}; mkdir -m 700 ${p}/${S}; echo 'of root' > ${p}/${S}/file; mkdir ${p}/${S}/sub; echo more > ${p}/${S}/sub/x`)
    try { const look = () => asRoot(`cd ${p}; stat -c '%A %U %Y %n' ${S} ${S}/file ${S}/sub ${S}/sub/x; cat ${S}/file ${S}/sub/x`), mine = () => sh(`cd ${p}; find . \\( -name .git -o -name ${S} \\) -prune -o -type f -print0 | sort -z | xargs -0 -r sha256sum`), was = look(), before = mine(), c = chat(unc(p)), git = said(p); await c.capture(); const row = (await c.row())?.status ?? 'missing'; const id2 = { ...c.id, itemId: 'two' }; await c.service.captureTurnBaseline({ ...id2, cwd: unc(p), wslDistro: D }); const row2 = (await c.storage.read({ kind: 'lookup', ...id2 }))?.status ?? 'missing'
      sh(`cd ${p}; echo agent > a.txt; echo agent > d/f; echo agent > agent-new.txt; mkdir nd; echo agent > nd/x`); const r = await c.restore(), same = mine() === before; sh(`cd ${p}; echo again > a.txt`); const r2 = await c.service.restoreForRewind({ ...id2, operationId: 'op2', isWorkspaceBusy: async () => false }), left = leftovers(p)
      verdict(`modes: ${ignored ? '3d a folder of root (700), data/* ignored' : '3c a folder of root (700), not ignored'}, two messages`, row === 'ready' && row2 === 'ready' && r.ok === true && r2.ok === true && same && mine() === before && look() === was && !left.length, { row, row2, restore: r, restore2: r2, filesAsBefore: mine() === before, rootFolder: look() === was ? 'untouched' : 'CHANGED', differ: mine() === before ? [] : mine().split('\n').filter((x) => !before.includes(x)), left, git, warnings: c.warnings })
    } finally { asRoot(`rm -rf ${p}/${S}`) }
  })
  // The closed folder is recorded at the message; the agent renames its parent and it is still closed at the rewind.
  await guarded('wrap home', async () => {
    const p = setup('wrap'), c = chat(unc(p)); sh(`cd ${p}; mkdir -p wrap/c; echo 'of the user' > wrap/c/mine; echo open > wrap/open; sleep 2.2; chmod 000 wrap/c`); await c.capture(); const row = (await c.row())?.status ?? 'missing'; sh(`cd ${p}; mv wrap wrap2; echo agent > a.txt; echo agent > agent-new.txt`); const r = await c.restore()
    const all = sh(`cd ${p}; find . \\( -path ./.git/objects -o -path ./.git/hooks \\) -prune -o -print 2>/dev/null | grep -E 'wrap|/c$|mine|orca-rewind' || true`).trim().split('\n'), closed = all.filter((x) => /\/c$/.test(x)); for (const x of closed) sh(`cd ${p}; stat -c '%a %n' '${x}'; chmod 755 '${x}'`); const mine = closed.map((x) => x + ' = ' + cat(p, x + '/mine')), hidden = closed.some((x) => x.startsWith('./.git/'))
    verdict('modes: wrap in /home, the agent renames the parent of the closed folder', row !== 'ready' ? null : !hidden && mine.some((x) => x === './wrap2/c = of the user') && r.ok === true && r.keptFilesOfUnknownAge === true && cat(p, 'a.txt') === 'tracked' && !existsSync(unc(p) + '\\agent-new.txt'), { row, restore: r, closedFolderNow: mine, all, a: cat(p, 'a.txt'), agentFile: cat(p, 'agent-new.txt'), warnings: c.warnings })
  })
  await guarded('rewind 000', async () => {
    const p = setup('r'), c = chat(unc(p)); await c.capture(); const row = (await c.row())?.status; sh(`cd ${p}; echo agent > a.txt; echo agent > d/f; chmod 000 d`); const git = said(p), r = await c.restore(); sh(`chmod 755 ${p}/d`); const a = cat(p, 'a.txt'), f = cat(p, 'd/f'), left = leftovers(p)
    verdict('modes: checkpoint saved, the folder is chmod 000 at the rewind', row !== 'ready' ? null : r.reason === 'file-restore-failed' && a === 'agent' && f === 'agent', { a, 'd/f': f, row, restore: r, left, git, warnings: c.warnings })
  })
  for (const noise of [false, true]) await guarded(`plain ${noise}`, async () => {
    const p = setup(noise ? 'noise' : 'plain'); if (noise) sh('for f in .bashrc .profile .bash_profile; do [ -e ~/$f ] && cp ~/$f ~/$f.qa || touch ~/$f.none; printf "echo qa-noise-from-%s >&2\n" $f | cat - ~/$f > ~/.t 2>/dev/null || true; mv ~/.t ~/$f; done')
    try { const seen = noise ? spawnSync('wsl.exe', ['-d', D, '-u', 'u', '--exec', 'bash', '-ilc', 'true'], { encoding: 'utf8', env, windowsHide: true }).stderr : '', before = tree(p), c = chat(unc(p)); await c.capture(); const row = (await c.row())?.status; sh(`cd ${p}; echo agent > a.txt; echo agent > d/f; echo agent > agent-new.txt; rm b.txt sub/a.txt`); const r = await c.restore(), end = tree(p), left = leftovers(p)
      verdict('modes: ordinary rewind in /home' + (noise ? ', the shell start-up files print to stderr' : ''), noise && !/qa-noise/.test(seen) ? null : row === 'ready' && r.ok === true && !r.keptFilesOfUnknownAge && end === before && !left.length, { row, restore: r, filesAsBefore: end === before, left, noise: seen.slice(-200), warnings: c.warnings })
    } finally { if (noise) sh('for f in .bashrc .profile .bash_profile; do rm -f ~/$f; [ -e ~/$f.qa ] && mv ~/$f.qa ~/$f || rm -f ~/$f.none; done') }
  })
  const fs = await import('node:fs'), winTree = (d, rel = '') => readdirSync(d, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1)).flatMap((e) => (e.name === '.git' && !rel ? [] : e.isDirectory() ? winTree(join(d, e.name), rel + e.name + '/') : [rel + e.name + '=' + JSON.stringify(readFileSync(join(d, e.name), 'utf8'))]))
  const winSetup = (n, config = {}) => { const p = `C:\\qarw\\win-${BUILD}\\m-${n}`; fs.rmSync(p, { recursive: true, force: true }); mkdirSync(join(p, 'd'), { recursive: true }); winGit(p, 'init', '-q', '-b', 'main'); for (const [k, v] of Object.entries({ 'user.name': 'qa', 'user.email': 'qa@example.invalid', 'core.autocrlf': 'false', ...config })) winGit(p, 'config', k, v); writeFileSync(join(p, 'a.txt'), 'tracked\r\nsecond\r\n'); writeFileSync(join(p, 'lf.txt'), 'tracked\nsecond\n'); writeFileSync(join(p, 'd', 'f'), 'tracked\n'); winGit(p, 'add', '.'); winGit(p, 'commit', '-qm', 'one'); writeFileSync(join(p, 'd', 'f'), 'edited by the user\n'); return p }
  const winSaid = (p) => Object.fromEntries([['status', '--porcelain'], ['diff-files', '--name-only'], ['add', '-A', '-n', '.']].map((a) => { const r = spawnSync('git.exe', a, { cwd: p, encoding: 'utf8', env }); return ['git ' + a.join(' '), { exit: r.status, stdout: r.stdout, stderr: r.stderr }] }))
  // A real add into a scratch index: only that prints the CRLF warnings.
  const realAdd = (p) => { const i = 'C:\\qarw\\scratch-index'; fs.rmSync(i, { force: true }); const e = { ...env, GIT_INDEX_FILE: i }; spawnSync('git.exe', ['read-tree', 'HEAD'], { cwd: p, env: e }); const r = spawnSync('git.exe', ['add', '-A', '.'], { cwd: p, encoding: 'utf8', env: e }); fs.rmSync(i, { force: true }); return { exit: r.status, stderr: r.stderr } }
  for (const [n, config] of Object.entries({ plain: {}, 'crlf-input': { 'core.autocrlf': 'input', 'core.safecrlf': 'warn' }, 'crlf-true': { 'core.autocrlf': 'true', 'core.safecrlf': 'warn' } })) await guarded('windows ' + n, async () => {
    const p = winSetup(n, config); writeFileSync(join(p, 'lf.txt'), 'tracked\nedited by the user\n'); writeFileSync(join(p, 'mine.txt'), 'untracked\r\nof the user\n'); await sleep(2500); const git = { ...winSaid(p), 'git add -A into a scratch index': realAdd(p) }, before = winTree(p), c = chat(p, 'one', null); await c.capture(); const row = (await c.row())?.status; writeFileSync(join(p, 'a.txt'), 'agent\r\n'); writeFileSync(join(p, 'lf.txt'), 'agent\n'); writeFileSync(join(p, 'agent-new.txt'), 'agent\r\n'); fs.rmSync(join(p, 'd', 'f')); const r = await c.restore(), end = winTree(p)
    verdict(`modes: ordinary rewind on C:, ${n === 'plain' ? 'no CRLF setting' : JSON.stringify(config)}`, row === 'ready' && r.ok === true && !r.keptFilesOfUnknownAge && end.join() === before.join(), { row, restore: r, filesAsBefore: end.join() === before.join(), differ: end.filter((x) => !before.includes(x)), git, warnings: c.warnings })
  })
  const me = spawnSync('whoami.exe', [], { encoding: 'utf8', env }).stdout.trim(), acl = (d, ...a) => { const r = spawnSync('icacls.exe', [d, ...a], { encoding: 'utf8', env }); return `${r.status} ${(r.stdout + r.stderr).trim().replace(/\s+/g, ' ').slice(0, 200)}` }, readable = (d) => { try { return readdirSync(d).join() } catch (e) { return e.code } }, text = (f) => { try { return readFileSync(f, 'utf8').trim() } catch (e) { return e.code } }
  const LFS = { 'filter.lfs.clean': 'git-lfs clean -- %f', 'filter.lfs.smudge': 'git-lfs smudge -- %f', 'filter.lfs.process': 'git-lfs filter-process', 'filter.lfs.required': 'true' }; log('git-lfs ' + (spawnSync('git-lfs.exe', ['version'], { encoding: 'utf8', env }).stdout ?? 'none').trim())
  const lfsSetup = (n, lfs) => { const p = winSetup(n, lfs ? LFS : {}); if (lfs) { writeFileSync(join(p, '.gitattributes'), '*.bin filter=lfs diff=lfs merge=lfs -text\n'); writeFileSync(join(p, 'big.bin'), 'large file\n'); winGit(p, 'add', '.gitattributes', 'big.bin'); winGit(p, 'commit', '-qm', 'lfs') } return p }
  for (const lfs of [false, true]) for (const [n, other] of [['clean', false], ['edited', true]]) await guarded(`windows deny ${n} ${lfs}`, async () => {
    const p = lfsSetup(`deny-${n}-${lfs}`, lfs), d = join(p, 'd'); if (other) writeFileSync(join(p, 'lf.txt'), 'edited too\n'); await sleep(2500)
    const c = chat(p, 'one', null), denied = acl(d, '/deny', me + ':(OI)(CI)(R)'), read = readable(d), git = winSaid(p); await c.capture(); const row = (await c.row())?.status ?? 'missing', undone = acl(d, '/remove:d', me); writeFileSync(join(p, 'a.txt'), 'agent\r\n'); const r = await c.restore(), f = text(join(d, 'f'))
    verdict(`modes: 7 tracked folder on C:, reading denied while the checkpoint is taken, ${other ? 'another file edited too' : 'nothing else edited'}${lfs ? ', LFS filter' : ''}`, read === 'f' ? null : f === 'edited by the user' && r.reason === 'checkpoint-unavailable', { userEdit: f, readWhileDenied: read, denied, undone, row, restore: r, git, warnings: c.warnings })
  })
  // #90799: Git's untracked cache has seen the closed folder as empty, so the message's checkpoint may not know of the user's file in it.
  for (const lfs of [false, true]) for (const cached of [true, false]) for (const dirty of [false, true]) for (const written of [false, true]) if (!lfs || (cached && !dirty)) await guarded(`ucache home ${cached} ${dirty} ${written}${lfs ? ' lfs' : ''}`, async () => {
    const p = setup('uc'), c = chat(unc(p)); sh(`cd ${p}; ${dirty ? 'true' : 'git commit -qam rest'}; git config core.untrackedCache ${cached}; ${lfs ? 'git config filter.lfs.clean cat; git config filter.lfs.smudge cat;' : ''} mkdir dbs; echo 'of the user' > dbs/db.txt; chmod 644 dbs/db.txt; git status >/dev/null; sleep 2.2; chmod 000 dbs; sleep 2.2`); const git = said(p); sh(`cd ${p}; git status >/dev/null 2>&1; git status >/dev/null 2>&1`)
    const cache = sh(`cd ${p}; grep -c UNTR .git/index || true; stat -c %a dbs`).trim().replace('\n', ' lines with UNTR, data mode '), ignored = sh(`cd ${p}; git check-ignore dbs/db.txt || true`).trim(), direct = sh(`cd ${p}; GIT_OPTIONAL_LOCKS=0 git -c core.fsmonitor=false -c core.untrackedCache=false status --porcelain=v2 --branch --untracked-files=normal --ignore-submodules=none 2>&1`).trim(); await c.capture(); const row = await c.row(), message = c.ref ? sh(`cd ${p}; git log -1 --format=%B ${c.ref} 2>&1 || true`).trim().slice(0, 300) : ''
    sh(`cd ${p}; chmod 755 dbs; chmod 600 dbs/db.txt; ${written ? "echo 'written after the message' >> dbs/db.txt;" : ''} echo agent > a.txt; echo agent > agent-new.txt`); const r = await c.restore(), f = cat(p, 'dbs/db.txt'), where = sh(`cd ${p}; find . -name db.txt; true`).trim(), want = 'of the user' + (written ? '\nwritten after the message' : '')
    verdict(`modes: closed folder in /home opened after the message, untracked cache ${cached ? 'on' : 'off'}, ${dirty ? 'an older edit of the user' : 'everything committed'}${written ? ', the user writes to the file' : ''}${lfs ? ', LFS filter' : ''}`, ignored || row?.status !== 'ready' || !/could not open directory 'dbs/.test(direct) || (cached && !/^[1-9]/.test(cache)) ? null : f === want && r.ok === true && r.keptFilesOfUnknownAge === true && cat(p, 'a.txt') === 'tracked', { userFile: f, where, a: cat(p, 'a.txt'), cache, ignored, direct, message, restore: r, git, warnings: c.warnings })
  })
  for (const own of [true, false]) await guarded('usub ' + own, async () => {
    const p = setup('usub'), o = '/home/u/qarw-sub'; sh(`rm -rf ${o}; mkdir ${o}; cd ${o}; git init -q -b main; git config user.name qa; git config user.email qa@example.invalid; echo tracked > s.txt; mkdir k; echo tracked > k/t.txt; git add .; git commit -qm sub; cd ${p}; git commit -qam rest; git -c protocol.file.allow=always submodule --quiet add ${o} mod; git commit -qm mod; git config core.untrackedCache true; cd mod; git config core.untrackedCache ${own}; mkdir new; echo 'of the user' > new/n.txt; echo 'edited by the user' > s.txt; sleep 2.2; git status >/dev/null; git status >/dev/null; cd ..; git status >/dev/null; git status >/dev/null; sleep 2.2`)
    const X = p + '/.git/modules/mod/index', see = () => sh(`sha256sum < ${X}; stat -c '%s %y %i' ${X}; grep -c UNTR ${X} || true; sha256sum < ${p}/.git/index; grep -c UNTR ${p}/.git/index || true`).trim().split('\n').map((x) => x.replace(/ +-$/, '')), before = see(), seen = sh(`cd ${p}; GIT_OPTIONAL_LOCKS=0 git status --porcelain`).trim(), c = chat(unc(p)); await c.capture(); const after = see(), row = (await c.row())?.status ?? 'missing'
    verdict(`modes: a changed submodule, its own untracked cache ${own ? 'on' : 'off'}: its index is the same after the checkpoint`, row !== 'ready' || !/mod/.test(seen) || (own && !/^[1-9]/.test(before[2])) ? null : before[0] === after[0] && before[1] === after[1] && before[3] === after[3], { row, git: seen, before, after, left: leftovers(p), warnings: c.warnings })
  })
  await guarded('wsub', async () => {
    const o = winSetup('subsrc'), p = winSetup('usub'); winGit(o, 'commit', '-qam', 'rest'); winGit(p, 'commit', '-qam', 'rest'); winGit(p, '-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'add', o.replaceAll('\\', '/'), 'mod'); winGit(p, 'commit', '-qm', 'mod'); const m = join(p, 'mod'); for (const d of [p, m]) winGit(d, 'update-index', '--untracked-cache')
    mkdirSync(join(m, 'new')); writeFileSync(join(m, 'new', 'n.txt'), 'of the user\n'); writeFileSync(join(m, 'a.txt'), 'edited by the user\r\n'); await sleep(2200); for (const d of [m, m, p, p]) winGit(d, 'status'); await sleep(2200)
    const { createHash } = await import('node:crypto'), X = join(p, '.git', 'modules', 'mod', 'index'), see = () => [X, join(p, '.git', 'index')].map((f) => { const b = readFileSync(f), st = fs.statSync(f); return { sha: createHash('sha256').update(b).digest('hex'), mtime: st.mtimeMs, UNTR: b.includes('UNTR') } })
    const before = see(), seen = spawnSync('git.exe', ['--no-optional-locks', 'status', '--porcelain'], { cwd: p, encoding: 'utf8', env }).stdout.trim(), c = chat(p, 'one', null); await c.capture(); const after = see(), row = (await c.row())?.status ?? 'missing'
    verdict('modes: a changed submodule on C:, its own untracked cache on: its index is the same after the checkpoint', row !== 'ready' || !/mod/.test(seen) || !before[0].UNTR ? null : JSON.stringify(before) === JSON.stringify(after), { row, git: seen, before, after, warnings: c.warnings })
  })
  await guarded('ucache windows', async () => {
    const p = winSetup('uc'), u = join(p, 'data'); winGit(p, 'commit', '-qam', 'rest'); winGit(p, 'config', 'core.untrackedCache', 'true'); mkdirSync(u); writeFileSync(join(u, 'db.txt'), 'of the user\n'); winGit(p, 'status'); await sleep(2200)
    const c = chat(p, 'one', null), denied = acl(u, '/deny', me + ':(OI)(CI)(R)'), read = readable(u); await sleep(2200); const git = winSaid(p); winSaid(p); winSaid(p); const cache = readFileSync(join(p, '.git', 'index')).includes('UNTR'); await c.capture(); const row = (await c.row())?.status ?? 'missing', opened = acl(u, '/remove:d', me), perm = acl(join(u, 'db.txt'), '/grant', me + ':F'); writeFileSync(join(p, 'a.txt'), 'agent\r\n'); writeFileSync(join(p, 'agent-new.txt'), 'agent\r\n')
    const now = readable(u), r = await c.restore(), f = text(join(u, 'db.txt')), a = text(join(p, 'a.txt')); verdict('modes: untracked cache on C:, closed folder opened after the message', read === 'db.txt' || now !== 'db.txt' || row !== 'ready' || !cache ? null : f === 'of the user' && r.ok === true && r.keptFilesOfUnknownAge === true && /^tracked/.test(a), { userFile: f, a, agentFile: text(join(p, 'agent-new.txt')), readWhileDenied: read, openAgain: now, cache, denied, opened, perm, row, restore: r, git, warnings: c.warnings })
  })
  await guarded('wrap windows', async () => {
    const p = winSetup('wrap'), u = join(p, 'wrap', 'c'); mkdirSync(u, { recursive: true }); writeFileSync(join(u, 'mine'), 'of the user\n'); writeFileSync(join(p, 'wrap', 'open'), 'open\n'); await sleep(2500)
    const c = chat(p, 'one', null), denied = acl(u, '/deny', me + ':(OI)(CI)(R)'), read = readable(u); await c.capture(); const row = (await c.row())?.status ?? 'missing'; fs.renameSync(join(p, 'wrap'), join(p, 'wrap2')); writeFileSync(join(p, 'a.txt'), 'agent\r\n'); writeFileSync(join(p, 'agent-new.txt'), 'agent\r\n'); const r = await c.restore()
    const walk = (d, rel = '') => { let l = []; try { l = readdirSync(d, { withFileTypes: true }) } catch {} return l.flatMap((e) => (rel === '.git/' && /^(objects|hooks)$/.test(e.name) ? [] : e.isDirectory() ? [rel + e.name + '/', ...walk(join(d, e.name), rel + e.name + '/')] : [rel + e.name])) }
    const all = walk(p).filter((x) => /wrap|\/c\/$|^c\/$|orca-rewind/.test(x)), closed = all.filter((x) => /(^|\/)c\/$/.test(x)); for (const x of closed) acl(join(p, x), '/remove:d', me); const mine = closed.map((x) => x + ' = ' + text(join(p, x, 'mine'))), hidden = closed.some((x) => x.startsWith('.git/'))
    verdict('modes: wrap on C:, the agent renames the parent of the closed folder', read === 'mine' || row !== 'ready' ? null : !hidden && mine.some((x) => x === 'wrap2/c/ = of the user') && r.ok === true && r.keptFilesOfUnknownAge === true && /^tracked/.test(text(join(p, 'a.txt'))) && !existsSync(join(p, 'agent-new.txt')), { row, readWhileDenied: read, denied, restore: r, closedFolderNow: mine, all, a: text(join(p, 'a.txt')), agentFile: text(join(p, 'agent-new.txt')), warnings: c.warnings })
  })
  for (const lfs of [false, true]) for (const still of [false, true]) await guarded(`windows untracked deny ${still} ${lfs}`, async () => {
    const p = lfsSetup(`udeny-${still}-${lfs}`, lfs), u = join(p, 'u'); mkdirSync(u); writeFileSync(join(u, 'mine'), 'of the user\n'); await sleep(2500)
    const c = chat(p, 'one', null), denied = acl(u, '/deny', me + ':(OI)(CI)(R)'), read = readable(u), git = winSaid(p); await c.capture(); const row = (await c.row())?.status ?? 'missing'; if (!still) acl(u, '/remove:d', me); writeFileSync(join(p, 'a.txt'), 'agent\r\n'); const r = await c.restore(), closed = readable(u), undone = acl(u, '/remove:d', me), f = text(join(u, 'mine')), a = text(join(p, 'a.txt'))
    verdict(`modes: 7b untracked folder on C:, reading denied at the message${still ? ' and still at the rewind' : ', allowed later'}${lfs ? ', LFS filter' : ''}`, read === 'mine' || (still && closed === 'mine') ? null : f === 'of the user' && row === 'ready' && r.ok === true && /^tracked/.test(a) && (still || r.keptFilesOfUnknownAge === true), { userFile: f, a, readWhileDenied: read, atTheRewind: closed, denied, undone, row, restore: r, git, warnings: c.warnings })
  })
}
// Links made and read by the distro itself. The checks use only what BusyBox has.
if (PHASE === 'dlinks') {
  log('tools ' + sh('. /etc/os-release; echo "$ID $VERSION_ID"; readlink -f "$(command -v stat)"; readlink -f "$(command -v readlink)"; readlink -f "$(command -v xargs)"; readlink -f "$(command -v sh)"; git --version').trim().replaceAll('\n', ' | '))
  await guarded('warm-up', async () => { make('/home/u/qarw/warm'); sh('echo x > /home/u/qarw/warm/a.txt'); await chat(unc('/home/u/qarw/warm')).capture() })
  const p = PLACES.home + '/dl', o = '/home/u/outside-dl', T = D + ': '
  const see = (d) => sh(`cd ${d}; find . -name .git -prune -o -print | LC_ALL=C sort | while IFS= read -r f; do if [ -L "$f" ]; then echo "l $f -> $(readlink "$f")"; elif [ -d "$f" ]; then echo "d $f"; else echo "f $f $(sha256sum < "$f" | cut -c1-12)"; fi; done`).trim()
  const KINDS = { 'folder in the repo': 'other', 'folder outside': o, 'file in the repo': 'other/a.txt', 'file outside': o + '/x.txt', nothing: 'nowhere', itself: 'SELF' }
  const ln = (s, target) => s.replace(/LN (\S+)/g, (_, n) => `ln -s '${target === 'SELF' ? n.split('/').at(-1) : target}' ${n}`), all = (dir) => Object.values(KINDS).map((t, i) => ln(`LN ${dir}l${i}`, t)).join('; ')
  /** before: the user's state (older than the checkpoint); act: the agent's work; fails: the filter of a changed file ends with an error */
  async function one(name, before, act, { fails = false, stopIt = false, refused = false, target } = {}) { await guarded(name, async () => {
    make(p); sh(`rm -rf ${o}; mkdir ${o}; echo out > ${o}/x.txt; cd ${p}; mkdir other; echo a > other/a.txt; echo b > other/b.txt; printf '*.flt filter=qa\n' > .gitattributes; echo tracked > z.flt; git config filter.qa.clean cat; git config filter.qa.smudge cat; git add .; git commit -qm two; ${ln(before, target)}; echo mine > mine.txt; sleep 2.3`)
    const c = chat(unc(p)), was = see(p), outside = see(o), cap = await c.capture(), ready = (await c.row())?.status
    sh(`cd ${p}; echo agent > b.txt; echo agent > z.flt; echo agent > agent-new.txt; ${ln(act, target)}${fails ? "; echo 'exit 1' > /home/u/kinds.sh; git config filter.qa.smudge 'sh /home/u/kinds.sh'; git config filter.qa.required true" : ''}`)
    const agent = see(p); let stopped = null; scratch = []
    const watching = stopIt && (async () => { const t = Date.now(); while (Date.now() - t < 60000) { if (scratch.filter((x) => /rewind-backup/.test(x)).length >= stopIt) { stopped = `${Date.now() - t} ms into the rewind, after ${scratch.length} calls on the backup`; spawnSync('wsl.exe', ['--terminate', D], { env, windowsHide: true, timeout: 30000 }); return } await new Promise((r) => setTimeout(r, 1)) } })()
    distroCalls = []; const res = await c.restore(); await watching; const end = see(p), left = leftovers(p), want = fails || refused ? agent : was, A = want.split('\n'), B = end.split('\n'), differ = [...A.filter((x) => !B.includes(x)).map((x) => 'missing ' + x), ...B.filter((x) => !A.includes(x)).map((x) => 'extra ' + x)]
    const inLeft = left.length ? sh(`find ${left.filter((x) => x.startsWith('/')).map(q).join(' ')} | head -30`).trim().split('\n') : undefined
    const more = { restore: res, calls: distroCalls.map((x) => [x.removal ? 'removal' : 'call', x.ms, x.exit]).slice(0, 12), differ: differ.slice(0, 12), left, inLeft, captureMs: cap.ms, warnings: c.warnings }
    if (stopIt) { const dir = res.partlyRestored?.backupDir, inBackup = dir ? see(q(dir.replace(/^\\\\[^\\]+\\[^\\]+/, '').replaceAll('\\', '/'))) : '', hash = (l) => (l[0] === 'f' ? l.split(' ').at(-1) : l[0] === 'l' ? l.split(' -> ')[1] : null), lost = agent.split('\n').filter((l) => hash(l) && !B.includes(l) && !was.split('\n').includes(l) && !inBackup.includes(hash(l))); return verdict(T + name, !stopped ? null : res.ok ? 'info' : !lost.length && (end === agent || !!dir), { stopped, notInPlaceNorBackup: lost, inBackup: inBackup.split('\n').slice(0, 20), ...more }) }
    verdict(T + name, ready !== 'ready' ? null : see(o) === outside && res.ok === !(fails || refused) && !differ.length && !left.length && !res.partlyRestored, { ...more, capture: ready })
  }) }
  const two = "mkdir older; echo 'old file of the user' > older/f; LN tl; git add tl; git commit -qm tl"
  for (const [k, target] of Object.entries(KINDS)) await one(`1 committed link to ${k}, untouched, and an older untracked file`, two, 'true', { target })
  // #91035: only committed links
  for (const [k, target] of Object.entries(KINDS)) await one(`0 committed link to ${k}, an older ignored file, the agent removes the ignore rule`, "LN tl; git add tl; git commit -qm tl; mkdir mydb; echo 'of the user' > mydb/old.db; echo mydb/ >> .git/info/exclude", ': > .git/info/exclude', { target })
  const SIX = Object.values(KINDS).map((t, i) => ln(`LN t${i}`, t)).join('; ') + "; git add .; git commit -qm six; mkdir mydb; echo 'of the user' > mydb/old.db; echo mydb/ >> .git/info/exclude", OPEN = ': > .git/info/exclude; '
  for (const [k, act] of Object.entries({ 'untouched': 'true', 'all deleted': 'rm t0 t1 t2 t3 t4 t5', 'all replaced by files': 'rm t0 t1 t2 t3 t4 t5; for i in 0 1 2 3 4 5; do echo agent > t$i; done', 'two deleted, two replaced': 'rm t0 t4 t1 t3; echo agent > t1; echo agent > t3' })) for (const fails of [false, true]) await one(`0 six committed links, ${k}, an older ignored file${fails ? ', the rewind fails' : ''}`, SIX, OPEN + act, { fails })
  await one('0 the agent adds a link: refused, nothing changed', 'LN tl; git add tl; git commit -qm tl', 'ln -s other new-link', { target: 'other', refused: true })
  await one('2 the agent adds links of all six kinds', 'true', `${all('')}; ln -s other "it's a link"; ln -s "o t'h/er" 'sp ace'`)
  await one("3 the same, and the user's older ignored link", 'mkdir data; ln -s ../other data/l; ln -s nowhere data/n', all(''))
  await one("3 the same, and the agent empties .gitignore", 'mkdir data; ln -s ../other data/l; ln -s nowhere data/n', `${all('')}; : > .gitignore`)
  await one('4 the agent adds a folder with links of all six kinds', 'true', `mkdir -p nd/deep; ${all('nd/')}; ${all('nd/deep/')}`)
  const ND = `mkdir -p nd/deep; echo agent > nd/file; echo agent > nd/deep/file; ${all('nd/')}; ${all('nd/deep/')}`
  for (const fails of [false, true]) await one(`7 the agent adds a folder with files and links${fails ? ', the rewind fails' : ''}`, 'true', ND, { fails })
  await one('7 the agent replaces a tracked folder by a link to itself: refused', 'true', 'rm -r sub; ln -s sub sub', { refused: true })
  // #91235: links in numbers; `many` holds a tracked file, so each link is removed on its own
  const FEW = [`mkdir uf; LN tl; git add tl; git commit -qm tl; ln -s nowhere uf/old; ln -s ../other uf/old2; echo uf/ >> .git/info/exclude`, `sleep 1.3; : > .git/info/exclude; ln -s other top1; ln -s nowhere top2; mkdir nf; echo agent > nf/file; ln -s ../other nf/l1; ln -s 'no where' nf/l2; ln -sfn other/b.txt tl`]
  for (const fails of [false, true]) await one(`8 a few links, one committed link led elsewhere, older ignored links of the user${fails ? ', the rewind fails' : ''}`, ...FEW, { target: 'other', fails })
  const MANY = 'mkdir many; echo tracked > many/keep.txt; git add many; git commit -qm many; mkdir uf; ln -s nowhere uf/old; ln -s ../other uf/old2; ln -s nowhere many/user-old; echo uf/ >> .git/info/exclude; echo many/user-old >> .git/info/exclude', many = (n) => `sleep 1.3; : > .git/info/exclude; a=$(printf '%030d' 0); b=$(printf '%0114d' 0); i=1; while [ $i -le ${n} ]; do k=$(printf '%04d' $i); if [ $i -le 240 ]; then t="../nowhere/short-$k-$a"; else t="../nowhere/long-$k-$b"; fi; ln -s "$t" many/l$k; i=$((i+1)); done`
  for (const n of [400, 1200]) for (const fails of [false, true]) await one(`8 ${n} new links beside a tracked file${fails ? ', the rewind fails' : ''}`, MANY, many(n), { fails })
  for (const gone of [60, 700]) await guarded(`8 wsl.exe of the removal is ended after ${gone} links`, async () => {
    make(p); sh(`cd ${p}; ${MANY}; echo 'of the user' > mine.txt; sleep 2.3`); const c = chat(unc(p)); await c.capture(); const ready = (await c.row())?.status; sh(`cd ${p}; echo agent > b.txt; echo agent > agent-new.txt; ${many(1000)}`)
    const agent = see(p), count = () => readdirSync(unc(p + '/many')).length, full = count(); let killed = null, watching = null
    onRemoval = (child) => { onRemoval = null; watching = (async () => { const t = Date.now(); while (Date.now() - t < 60000 && child.exitCode === null) { const n = count(); if (n < full - gone) { const r = spawnSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { encoding: 'utf8', env, windowsHide: true }); killed = { afterMs: Date.now() - t, removedThen: full - n, removedAfterTheKill: full - count(), said: (r.stdout + r.stderr).replace(/\s+/g, ' ').slice(0, 300) }; return } await new Promise((r) => setTimeout(r, 10)) } })() }
    distroCalls = []; const res = await c.restore(); await watching; onRemoval = null; const end = see(p), procs = () => sh(`for f in /proc/[0-9]*/cmdline; do l=$(tr '\\0' ' ' < $f 2>/dev/null || true); case "$l" in *orca-rewind-*) echo "$f $l" | cut -c1-200;; esac; done; true`).trim(), now = procs(); await sleep(30000); const later = see(p), then = procs(), A = agent.split('\n'), diff = (x) => { const B = x.split('\n'); return [...A.filter((l) => !B.includes(l)).map((l) => 'missing ' + l), ...B.filter((l) => !A.includes(l)).map((l) => 'extra ' + l)] }, left = leftovers(p), dir = res.partlyRestored?.backupDir, linuxDir = dir ? dir.replace(/^\\\\[^\\]+\\[^\\]+/, '').replaceAll('\\', '/') : left.find((x) => /rewind-backup/.test(x)), files = linuxDir ? sh(`cat ${q(linuxDir + '/files.txt')} 2>/dev/null || echo NO files.txt; ls ${q(linuxDir)} | head -20`) : null
    const missing = A.filter((l) => l[0] === 'l' && !later.split('\n').includes(l)), unnamed = missing.filter((l) => !files?.includes(l.split(' -> ')[1]))
    log(T + 'KILLED CASE ' + JSON.stringify({ kind: res.ok ? 'worked' : res.partlyRestored ? 'partly restored' : 'plain failure', partly: res.partlyRestored, userLinks: later.split('\n').filter((l) => /uf\/|user-old/.test(l)), missingLinks: missing.length, missingNotNamedInTheBackup: unnamed.length, backup: linuxDir ?? null, filesTxt: files?.slice(0, 1200) }))
    verdict(T + `8 wsl.exe of the removal is ended after ${gone} links` + ': refused, every link is back, nothing runs on', ready !== 'ready' || !killed || !/SUCCESS/.test(killed.said) ? null : res.ok !== true && end === agent && later === agent && !now && !then, { killed, restore: res, differ: diff(end).slice(0, 8), differs: diff(end).length, differs30sLater: diff(later).length, processes: [now, then], left, calls: distroCalls.map((x) => [x.removal ? 'removal' : 'call', x.ms, x.exit]), warnings: c.warnings })
  })
  const FIVE = { 'a link in place of a tracked file': ['true', 'rm a.txt; LN a.txt'], 'a link in place of a tracked folder': ['true', 'rm -r sub; LN sub'], 'a tracked link changed': ['LN tl; git add tl; git commit -qm tl', 'ln -sfn other/b.txt tl'], 'a tracked link deleted': ['LN tl; git add tl; git commit -qm tl', 'rm tl'], 'a tracked link replaced by a file': ['LN tl; git add tl; git commit -qm tl', 'rm tl; echo agent-file > tl'], 'a new link and an untouched one of the user': ['LN ul', 'LN new-link'] }
  for (const [w, [first, act]] of Object.entries(FIVE)) for (const [k, target] of Object.entries(KINDS)) for (const fails of [false, true]) { if (process.env.QA_NO_SELF && /tracked folder/.test(w) && k === 'itself') continue; await one(`5 ${w}, to ${k}${fails ? ', the rewind fails' : ''}`, first, act, { target, fails }) }
  for (const i of [1, 3, 5, 8, 12]) await one(`6 the distro is stopped during the rewind, after ${i} calls`, 'LN tl; git add tl; git commit -qm tl', `${all('')}; rm tl; mkdir nd; ${all('nd/')}; for i in $(seq 1 300); do echo $i > nd/f$i; done`, { target: 'other', stopIt: i })
}
// #90821: a Windows project opened through a junction, which leads elsewhere before the rewind. Run main first: it saves the checkpoints for "saved by main".
if (PHASE === 'jmove') {
  const fs = await import('node:fs'), { createHash } = await import('node:crypto'), busy = async () => false
  const tree = (d, rel = '') => readdirSync(d, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1)).flatMap((e) => (e.name === '.git' ? [] : e.isDirectory() ? tree(join(d, e.name), rel + e.name + '/') : [rel + e.name + ' ' + createHash('sha256').update(readFileSync(join(d, e.name))).digest('hex').slice(0, 12)]))
  const disks = [...new Set(['C:\\qarw', ...['D:\\'].filter(existsSync).map((d) => d + 'qarw')])]; log('drives ' + disks.join(' ') + '; ' + spawnSync('fsutil.exe', ['fsinfo', 'drives'], { encoding: 'utf8', env }).stdout.trim())
  const agent = (d) => { writeFileSync(join(d, 'a.txt'), 'agent\n'); writeFileSync(join(d, 'agent-new.txt'), 'agent\n') }
  const create = (disk, n, above) => { const root = join(disk, 'j-' + BUILD + '-' + n); fs.rmSync(root, { recursive: true, force: true }); const A = join(root, 'one', 'A'), B = join(root, 'two', 'A'), J = join(root, 'J'); mkdirSync(join(A, 'sub'), { recursive: true }); mkdirSync(join(root, 'two')); winGit(A, 'init', '-q', '-b', 'main'); for (const [k, v] of [['user.name', 'qa'], ['user.email', 'qa@example.invalid'], ['core.autocrlf', 'false']]) winGit(A, 'config', k, v)
    for (const f of ['a.txt', 'b.txt', 'sub\\x.txt']) writeFileSync(join(A, f), 'tracked\n'); winGit(A, 'add', '.'); winGit(A, 'commit', '-qm', 'one'); writeFileSync(join(A, 'b.txt'), 'edited by the user\n'); writeFileSync(join(A, 'mine.txt'), 'of the user\n')
    const at = (d) => (above ? join(d, '..') : d), lead = (d) => { if (fs.lstatSync(J, { throwIfNoEntry: false })) fs.rmdirSync(J); fs.symlinkSync(at(d), J, 'junction') }; if (above !== null) lead(A)
    return { A, B, lead, cwd: above === null ? A : above ? join(J, 'A') : J, second: () => { winGit(A, 'worktree', 'add', '-q', B, '-b', 'other'); writeFileSync(join(B, 'a.txt'), 'mine\n'); writeFileSync(join(B, 'only-here.txt'), 'mine\n') } } }
  const go = async (name, r, c, id, row, want, before) => {
    const both = () => [r.A, r.B].map((d) => (existsSync(d) ? tree(d) : null)), was = both(), pre = await c.service.preflightRestoreForRewind({ ...id, isWorkspaceBusy: busy }).catch((e) => 'THREW ' + e.message), res = await c.service.restoreForRewind({ ...id, operationId: 'op', isWorkspaceBusy: busy }), now = both(), same = JSON.stringify(was) === JSON.stringify(now), rewound = tree(r.A).join() === before.join(), left = readdirSync(join(r.A, '.git')).filter((x) => /^orca-/.test(x) && x !== 'orca-checkpoint-indexes')
    verdict('junction project: ' + name, row?.status !== 'ready' ? null : !left.length && (want === 'ok' ? res.ok === true && rewound : res.reason === want && same), { want, preflight: pre, restore: res, A: rewound ? 'as before the message' : JSON.stringify(was[0]) === JSON.stringify(now[0]) ? 'as the agent left it' : 'OTHER', B: was[1] === null ? 'none' : JSON.stringify(was[1]) === JSON.stringify(now[1]) ? 'unchanged' : 'CHANGED: ' + now[1].filter((x) => !was[1].includes(x)).concat(was[1].filter((x) => !now[1].includes(x)).map((x) => 'gone ' + x)).join('; '), cwd: r.cwd, row: { folderTarget: row?.folderTarget ?? null, linkedFolder: row?.linkedFolder ?? null, gitCommonDir: row?.gitCommonDir, status: row?.status }, left, warnings: c.warnings })
  }
  let n = 0
  for (const disk of disks) for (const above of [false, true]) for (const moved of [false, true]) await guarded(`jmove ${disk[0]} ${above} ${moved}`, async () => {
    const r = create(disk, ++n, above); await sleep(2500); const before = tree(r.A), c = chat(r.cwd, 'one', null); await c.capture(); const row = await c.row(); agent(r.A); if (moved) { r.second(); r.lead(r.B) }
    await go(`${disk[0]}:, ${above ? 'junction above the project' : 'the project is the junction'}, ${moved ? 'leads to another worktree now' : 'not moved'}`, r, c, c.id, row, moved ? 'folder-changed' : 'ok', before)
  })
  for (const above of [null, false, true]) await guarded(`jmove saved ${above}`, async () => {
    const what = above === null ? 'plain' : above ? 'above' : 'direct', file = join(out, 'row-j-' + what + '.json')
    if (BUILD === 'main') { const r = create('C:\\qarw', 'saved-' + what, above); await sleep(2500); const before = tree(r.A), c = chat(r.cwd, 'one', null); await c.capture(); const row = await c.row(); agent(r.A); writeFileSync(file, JSON.stringify({ row, before, A: r.A, B: r.B, cwd: r.cwd })); return log('saved ' + JSON.stringify(row)) }
    const s = JSON.parse(readFileSync(file, 'utf8')), c = chat(s.cwd, 'one', null); await c.storage.write({ kind: 'upsert', row: s.row }); await go('checkpoint saved by main, ' + (above === null ? 'no link' : above ? 'junction above the project, not moved' : 'the project is the junction, not moved'), s, c, { sessionId: s.row.sessionId, itemId: s.row.itemId }, s.row, above === null ? 'ok' : 'folder-changed', s.before)
  })
}

if (PHASE === 'recheck') {
  const root = PLACES.home, busy = async () => false
  await guarded('warm-up', async () => { make('/home/u/qarw/warm'); sh('echo x > /home/u/qarw/warm/a.txt'); await chat(unc('/home/u/qarw/warm')).capture() })
  const user = (w) => sh('cd ' + q(w) + "; mkdir data; printf 'user row\\n' > data/user.db; printf 'edited by the user\\n' > b.txt"), agentWork = (w) => sh('cd ' + q(w) + "; mv data moved; printf 'agent\\n' > a.txt; printf 'agent\\n' > agent-new.txt")
  /** want.ok: a full rewind; otherwise nothing may change in any of the folders. */
  const check = async (name, { cwd, distro = D, repo, work, folder, watch = [repo], move, want, saved }) => {
    const c = chat(cwd, 'one', distro); let row = saved, cap = null
    if (saved) await c.storage.write({ kind: 'upsert', row }); else { user(work); await sleep(2500); cap = await c.capture(); row = await c.row(); agentWork(work); if (move) move() }
    const id = saved ? { sessionId: row.sessionId, itemId: row.itemId } : c.id, was = watch.map(manifest), pre = await c.service.preflightRestoreForRewind({ ...id, isWorkspaceBusy: busy }).catch((e) => 'THREW ' + e.message), r = await c.service.restoreForRewind({ ...id, operationId: 'op', isWorkspaceBusy: busy })
    const now = watch.map(manifest), left = watch.flatMap((p) => sh('test -d ' + q(p) + '/.git && echo y || true').trim() ? leftovers(p) : []), get = (x) => sh('cat ' + q(work + '/' + x) + ' 2>/dev/null || printf GONE').trim()
    const files = { tracked: get('a.txt'), userEdit: get('b.txt'), agentFile: get('agent-new.txt'), userFile: get('moved/user.db') === 'user row' ? 'KEPT' : 'DELETED' }, unchanged = was.every((x, i) => x === now[i])
    const rewound = r.ok === true && files.tracked === 'tracked' && files.userEdit === 'edited by the user' && files.agentFile === 'GONE' && files.userFile === 'KEPT', rowOk = Boolean(saved) || (row?.status === 'ready' && (folder === undefined || (row.linkedFolder ?? row.folderTarget ?? null) === folder) && (want.clock === undefined || typeof row.workspaceClockMs === 'number'))
    const ok = rowOk && !left.length && (want.clockOnly || (want.ok ? rewound && pre === null : unchanged && r.ok === false && r.reason === want.reason && pre === want.pre))
    verdict('recheck: ' + name, want.info ? 'info' : ok, { preflight: pre, restore: r, unchanged, ...files, folderTarget: row?.folderTarget ?? null, linkedFolder: row?.linkedFolder ?? null, clock: row?.workspaceClockMs ?? null, gitCommonDir: row?.gitCommonDir, row: row?.status, left, captureMs: cap?.ms, warnings: c.warnings })
    if (!want.ok && !unchanged) log('before:\n' + was.join('--\n') + 'after:\n' + now.join('--\n'))
  }
  const good = { ok: true, clock: true }
  for (const at of ['/sub', '']) await guarded('link ' + at, async () => { const p = root + '/k1' + (at ? 's' : 'r'), l = p + '-link'; make(p); sh('rm -f ' + q(l) + '; ln -s ' + q(p + at) + ' ' + q(l)); await check('1 link to ' + (at ? 'a subfolder' : 'the repo root') + ', not moved', { cwd: unc(l), repo: p, work: p + at, folder: p + at, want: good }) })
  for (const at of ['', '/sub']) for (const to of ['an unrelated repo', 'a copy with its .git', 'another worktree']) await guarded('moved ' + at + to, async () => {
    const p = root + '/k2' + (at ? 's' : 'r') + to.replace(/\W/g, ''), other = p + '-other', l = p + '-link'; make(p); sh('rm -rf ' + q(other) + ' ' + q(l) + '; ln -s ' + q(p + at) + ' ' + q(l))
    const move = () => { if (to === 'an unrelated repo') make(other); else sh(to.startsWith('a copy') ? 'cp -a ' + q(p) + ' ' + q(other) : 'cd ' + q(p) + '; git worktree add -q ' + q(other) + ' -b other'); sh('cd ' + q(other + at) + "; mkdir -p keep; printf 'mine\\n' > a.txt; printf 'mine\\n' > only-here.txt; printf 'mine\\n' > keep/x.txt; ln -sfn " + q(other + at) + ' ' + q(l)) }
    const why = to === 'an unrelated repo' ? 'checkpoint-unavailable' : 'folder-changed'; await check('2 link to ' + (at ? 'a subfolder' : 'the repo root') + ', then moved to ' + to, { cwd: unc(l), repo: p, work: p + at, watch: [p, other], move, want: { reason: why, pre: why } })
  })
  for (const at of ['', '/sub', null]) await guarded('old ' + at, async () => {
    const plain = at === null, k = plain ? 'p' : at ? 's' : 'r', p = '/home/u/qarw/old/k3' + k, l = plain ? p : p + '-link', file = join(out, 'row-k3' + k + '.json')
    if (BUILD === 'main') { make(p); if (!plain) sh('rm -f ' + q(l) + '; ln -s ' + q(p + at) + ' ' + q(l)); const w = plain ? p : p + at; user(w); await sleep(2500); const c = chat(unc(l)); await c.capture(); const row = await c.row(); agentWork(w); writeFileSync(file, JSON.stringify(row)); return log('saved ' + JSON.stringify(row)) }
    const saved = JSON.parse(readFileSync(file, 'utf8')); if (plain) return check("3 main's checkpoint of an ordinary /home folder", { cwd: saved.cwd, repo: p, work: p, saved, want: { ok: true } }); await check("3 main's checkpoint through a link to " + (at ? 'a subfolder' : 'the repo root'), { cwd: saved.cwd, repo: p, work: p + at, saved, want: process.env.QA_MAIN_LINKS ? { ok: true } : { reason: 'folder-changed', pre: 'folder-changed' } })
  })
  // Only for a main that records where a link leads: its checkpoint, and then the link is moved to another worktree.
  if (process.env.QA_MAIN_LINKS) for (const at of ['', '/sub']) await guarded('old, then moved ' + at, async () => {
    const p = '/home/u/qarw/old/k3m' + (at ? 's' : 'r'), other = p + '-other', l = p + '-link', file = join(out, 'row-k3m' + (at ? 's' : 'r') + '.json')
    if (BUILD === 'main') { make(p); sh('rm -rf ' + q(l) + ' ' + q(other) + '; ln -s ' + q(p + at) + ' ' + q(l)); user(p + at); await sleep(2500); const c = chat(unc(l)); await c.capture(); const row = await c.row(); agentWork(p + at); writeFileSync(file, JSON.stringify(row)); sh('cd ' + q(p) + '; git worktree add -q ' + q(other) + ' -b other; cd ' + q(other + at) + "; printf 'mine\\n' > a.txt; printf 'mine\\n' > only-here.txt; ln -sfn " + q(other + at) + ' ' + q(l)); return log('saved ' + JSON.stringify(row)) }
    const saved = JSON.parse(readFileSync(file, 'utf8')); await check("3 main's checkpoint through a link to " + (at ? 'a subfolder' : 'the repo root') + ', then moved to another worktree', { cwd: saved.cwd, repo: p, work: p + at, watch: [p, other], saved, want: { reason: 'folder-changed', pre: 'folder-changed' } })
  })
  await guarded('no clock', async () => {
    const p = '/home/u/qarw/old/k3n', file = join(out, 'row-k3n.json')
    if (BUILD === 'main') { make(p); user(p); await sleep(2500); const c = chat(unc(p)); await c.capture(); const row = await c.row(); agentWork(p); writeFileSync(file, JSON.stringify({ ...row, workspaceClockMs: null })); return }
    const row = JSON.parse(readFileSync(file, 'utf8')), c = chat(row.cwd); await c.storage.write({ kind: 'upsert', row }); const r = await c.service.restoreForRewind({ sessionId: row.sessionId, itemId: row.itemId, operationId: 'op', isWorkspaceBusy: busy }), get = (x) => sh('cat ' + q(p + '/' + x) + ' 2>/dev/null || printf GONE').trim(), left = leftovers(p)
    const f = { tracked: get('a.txt'), userEdit: get('b.txt'), agentFile: get('agent-new.txt'), userFile: get('moved/user.db') === 'user row' ? 'KEPT' : 'DELETED' }
    verdict("recheck: main's checkpoint of an ordinary /home folder, its clock removed", r.ok === true && r.keptFilesOfUnknownAge === true && f.tracked === 'tracked' && f.userEdit === 'edited by the user' && f.agentFile === 'agent' && f.userFile === 'KEPT' && !left.length, { restore: r, ...f, left, warnings: c.warnings })
  })
  await guarded('C:', async () => { const p = PLACES['mnt-c'] + '/k4'; make(p); await check('4 chat folder C:\\..., Git in the distro', { cwd: 'C:\\qarw\\' + BUILD + '\\k4', repo: p, work: p, want: { clockOnly: true, clock: true } }) })
  const net = (...a) => { const r = spawnSync('net.exe', ['use', ...a], { encoding: 'utf8', env }); return 'exit ' + r.status + ' ' + (r.stdout + r.stderr).trim().replace(/\s+/g, ' ') }
  await guarded('letter', async () => { log('map Z: ' + net('Z:', '\\\\wsl.localhost\\' + D, '/persistent:no')); try { for (const distro of [D, null]) { const n = 'k4z' + (distro ? 'd' : 'n'), p = root + '/' + n; make(p); await check('4 mapped letter to the distro, chat ' + (distro ? 'names the distro' : 'names no distro'), { cwd: 'Z:\\home\\u\\qarw\\' + BUILD + '\\' + n, distro, repo: p, work: p, want: good }) } } finally { log('remove Z: ' + net('Z:', '/delete', '/y')) } })
  await guarded('link to C:', async () => { const p = PLACES['mnt-c'] + '/k5', l = root + '/k5-link'; make(p); sh('mkdir -p ' + q(root) + '; rm -f ' + q(l) + '; ln -s ' + q(p) + ' ' + q(l)); await check('5 link in /home to a repo on /mnt/c', { cwd: unc(l), repo: p, work: p, want: { reason: 'file-restore-failed', pre: 'checkpoint-unavailable' } }) })
  await guarded('worktree', async () => { const p = root + '/k7', w = p + '-wt'; make(p); sh('cd ' + q(p) + '; rm -rf ' + q(w) + '; git worktree add -q ' + q(w) + ' -b wt'); await check('7 linked worktree in /home', { cwd: unc(w), repo: p, work: w, folder: null, want: good }) })
  for (const host of ['wsl.localhost', 'wsl$']) await guarded('plain ' + host, async () => { const p = root + '/k6' + host.length; make(p); await check('6 ordinary /home folder through ' + host, { cwd: unc(p, host), repo: p, work: p, folder: null, want: good }) })
}

if (PHASE === 'big') for (const [place, p, n] of [['home', '/home/u/qarw/big', 40000], ['mnt-c', '/mnt/c/qarw/big', 8000]]) await guarded(`case 3 big ${place}`, async () => {
  if (BUILD === 'main') { make(p); const t = Date.now(); sh(`cd ${q(p)}; python3 - <<'P'
import os,random
r=random.Random(7)
for i in range(${n}):
    d=f'src/d{i//100}'; os.makedirs(d,exist_ok=True); open(f'{d}/f{i}.txt','w').write(''.join(r.choices('abcdefgh \\n',k=3000)))
P
git add .; git commit -qm big; printf 'edited\\n' > a.txt; printf 'untracked\\n' > new.txt; sleep 2; git status --porcelain`); log(`big repo ${place}: ${n} files in ${Date.now() - t} ms`) }
  for (const round of [1, 2]) { const t = Date.now(), was = status(p), statusMs = Date.now() - t, c = chat(unc(p), `big${round}`), cap = await c.capture(), row = await c.row(), left = leftovers(p)
    verdict(`case 3 big ${place}, ${n} files, round ${round}`, row?.status === 'ready' && show(p, c.ref, 'a.txt') === 'edited\n' && show(p, c.ref, 'new.txt') === 'untracked\n' && was === status(p) && !left.length, { captureMs: cap.ms, index: cap.index, row: row?.status, plainStatusMs: statusMs, left, warnings: c.warnings }) }
})
hold.kill(); process.exit(0)
