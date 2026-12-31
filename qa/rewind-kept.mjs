// #90799 in the real window: a rewind of chat and files with a folder in the project that Git may not open. The rest is rewound, the folder stays, the notice about kept files appears. Stand-in agent on Windows, as chosen in the project's settings: only then a chat is offered while a WSL folder is opened from Windows
import * as q from './lib.mjs'
import { add, begin, U, verdict } from './mv.mjs'
import { install } from './offline-chats.mjs'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { select } from './spellings.mjs'
const { log, js, sleep, step } = q, TAG = 'rk', W = 'rewkept', J = (x, n = 1800) => (JSON.stringify(x) ?? 'undefined').slice(0, n)
const root = (c) => { const r = spawnSync('wsl.exe', ['-d', 'qarun', '-u', 'root', '--cd', '/', '--exec', 'bash', '-s'], { input: c + '\n', encoding: 'utf8', timeout: 60000, windowsHide: true }); return `${r.stdout ?? ''}${r.stderr ?? ''}`.replaceAll('\0', '').trim() }, NOTICE = "Some files were kept because Orca couldn't tell whether they were there before this message."
const DRIVE = 'C:\\qa-rewkept', D = (n) => join(DRIVE, n), agent = () => { try { return q.agentLogAll().filter((x) => /EDIT|START/.test(x)) } catch { return [] } }
const icacls = (n, ...a) => q.sh('icacls', [join(D(n), 'box'), ...a]).trim().split('\n')[0], shut = (n) => icacls(n, '/deny', '*S-1-1-0:(OI)(CI)(RX)'), unlock = (n) => icacls(n, '/remove:d', '*S-1-1-0')
const onDrive = (d, p = '.') => readdirSync(d).filter((f) => f !== '.git').sort().flatMap((f) => { try { return statSync(join(d, f)).isDirectory() ? onDrive(join(d, f), `${p}/${f}`) : [`${p}/${f}=${readFileSync(join(d, f), 'utf8').replaceAll('\n', ',')}`] } catch (e) { return [`${p}/${f} ${e.code}`] } })
const files = (n) => CASES[n].drive ? onDrive(D(n)).join('\n') : root(`cd /home/u/${W}/${n} && for f in $(find . -path ./.git -prune -o -type f -print | sort); do echo "$f=$(tr '\\n' ',' < $f)"; done; ls -la --time-style=+ | grep -v total`)
const box = (n) => root(`cd /home/u/${W}/${n} && mkdir box && echo rows > box/data.txt && chown -R root: box && chmod 700 box; ls -ld box`)
const boxD = (n) => { mkdirSync(join(D(n), 'box')); writeFileSync(join(D(n), 'box', 'data.txt'), 'rows\n'); return shut(n) }
const repoD = (n) => { mkdirSync(D(n), { recursive: true }); writeFileSync(join(D(n), 'a.txt'), `base ${n}\n`); for (const a of [['init', '-q', '-b', 'main'], ['add', 'a.txt'], ['-c', 'user.name=qa', '-c', 'user.email=qa@example.invalid', 'commit', '-qm', 'base']]) execFileSync('git', a, { cwd: D(n) }) }
// before: at the start; middle: after the second message; end: directly before the rewind; open: before the last look. A folder that was closed all the time is known, so no notice
const CASES = {
  none: { notice: false },
  closed: { before: box, notice: false },
  opened: { before: box, end: (n) => root(`cd /home/u/${W}/${n} && chmod 755 box && echo later > box/later.txt && ls -la box`), notice: true, later: true },
  added: { middle: box, notice: true },
  drvclosed: { drive: true, before: boxD, open: unlock, notice: false },
  drvopened: { drive: true, before: boxD, end: unlock, notice: true },
  drvadded: { drive: true, middle: boxD, open: unlock, notice: true }
}
async function chat(prompt) { let r; for (let i = 0; i < 3; i++) { r = await step('new chat ' + prompt, () => q.newChat(prompt), 700); if (!/NOCARD|NOCHAT/.test(J(r))) return; await q.shot(`no-card-${i}`); await q.esc(); await sleep(4000) } throw new Error('SETUP: no chat') }
async function one(n) {
  const c = CASES[n]; log(`\n##### ${n}`); if (c.drive) repoD(n); if (c.before) log('folder ' + c.before(n)); const P = c.drive ? D(n) : U(W, n), p = await add(P); if (!p?.id) throw new Error('SETUP: project not added ' + J(p)); log('agents on Windows ' + J(await js(`return !!(await g().updateProject('repo:'+A.id,{localWindowsRuntimePreference:{kind:'windows-host'}}))`, { id: p.id }))); await sleep(2000); await select(P); const had = agent().length
  await chat('turn-1 edit-1'); await sleep(3000); await step('say 2', () => q.say('turn-1 edit-2', 9000), 300); if (c.middle) log('folder ' + c.middle(n)); await step('say 3', () => q.say('turn-1 edit-3', 9000), 300); await sleep(4000)
  const used = files(n); log(`FILES before the rewind\n${used}\nagent\n${agent().slice(had).map((x) => x.slice(0, 200)).join('\n')}`); if (!/new-3\.txt=3/.test(used)) throw new Error('SETUP: the agent did not write three edits'); if (c.end) log('folder ' + c.end(n)); await q.shot(`${n}-before`)
  await js(`window.__seen=[];window.__look?.disconnect();const see=()=>{const t=document.body.innerText;if(t.includes(A.t)&&!window.__seen.length)window.__seen.push([Date.now(),[...document.querySelectorAll('*')].filter(e=>e.innerText?.includes(A.t)).pop()?.outerHTML.slice(0,300)])};window.__look=new MutationObserver(see);window.__look.observe(document.body,{childList:true,subtree:true,characterData:true});see();return 1`, { t: NOTICE })
  let early = null; const shots = (async () => { for (let i = 0; i < 40 && !early; i++) { await sleep(500); if (await js('return window.__seen.length').catch(() => 0)) early = await q.shot(`${n}-notice`).catch(String) } })()
  const r = await step('rewind chat and files to before edit-2', () => q.rewind('edit-2'), 1800); await shots; await sleep(3000); await q.shot(`${n}-after`); if (c.open) log('opened again ' + c.open(n)); const seen = await js('return window.__seen'), now = files(n), says = await js(`return document.body.innerText.split('\\n').filter(x=>/kept|restor|rewound|rewind/i.test(x)).slice(0,10)`); log(`FILES after the rewind\n${now}\nnotice ${J(seen)}, shot ${early}\nsays ${J(says)}`)
  const ran = r && !/^(NOBUTTON|NODIALOG)/.test([r].flat()[0]) && /true$/.test(String(r.files)); verdict(`${n}: the other files are rewound to before the second message`, ran ? /a\.txt=base[^\n]*edited 1,(\n|$)/m.test(now) && !/new-2|new-3/.test(now) && /new-1/.test(now) : null, { files: r?.files, dialog: r?.dialog })
  verdict(`${n}: the notice about kept files ${c.notice ? 'appears' : 'does not appear'}`, ran ? !!seen.length === c.notice : null, says); if (n !== 'none') verdict(`${n}: the closed folder is untouched`, ran ? now.includes('./box/data.txt=rows,') && (!c.later || now.includes('./box/later.txt=later,')) && (!!c.drive || / root root .* box$/m.test(now)) : null, now.split('\n').filter((x) => /box/.test(x)))
}
export async function run() {
  try { await begin(TAG, W, Object.keys(CASES).filter((n) => !CASES[n].drive), async () => install()) } catch (e) { log('SETUP THREW ' + e.stack); await q.shot('threw-setup').catch(() => ''); process.exit(0) }
  for (const n of Object.keys(CASES)) try { await one(n) } catch (e) { log(`CASE ${n}: ${/^SETUP/.test(e.message) ? 'NO RESULT ' + e.message : 'THREW ' + e.stack}`); await q.shot(`threw-${n}`).catch(() => '') }
  await q.killApp().catch(() => ''); process.exit(0)
}
