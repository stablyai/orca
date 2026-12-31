// #90799 in the real window: a rewind of chat and files with a folder in the project that Git may not open. The rest is rewound, the folder stays, the notice about kept files appears. Stand-in agent on Windows, as chosen in the project's settings: only then a chat is offered while a WSL folder is opened from Windows
import * as q from './lib.mjs'
import { add, begin, U, verdict } from './mv.mjs'
import { install } from './offline-chats.mjs'
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { select } from './spellings.mjs'
const { log, js, sleep, step } = q, TAG = 'rk', W = 'rewkept', J = (x, n = 1800) => (JSON.stringify(x) ?? 'undefined').slice(0, n)
const root = (s) => q.wsl('-d', 'qarun', '-u', 'root', '--', 'bash', '-c', s), NOTICE = "Some files were kept because Orca couldn't tell whether they were there before this message."
const DRIVE = 'C:\\qa-rewkept', agent = () => { try { return q.agentLogAll().filter((x) => /EDIT|START/.test(x)) } catch { return [] } }
const icacls = (...a) => q.sh('icacls', [join(DRIVE, 'box'), ...a]).trim().split('\n')[0]
const onDrive = (d = DRIVE, p = '.') => readdirSync(d).filter((f) => f !== '.git').sort().flatMap((f) => { try { return statSync(join(d, f)).isDirectory() ? onDrive(join(d, f), `${p}/${f}`) : [`${p}/${f}=${readFileSync(join(d, f), 'utf8').replaceAll('\n', ',')}`] } catch (e) { return [`${p}/${f} ${e.code}`] } })
const files = (n) => n === 'drive' ? onDrive().join('\n') : root(`cd /home/u/${W}/${n} && for f in $(find . -path ./.git -prune -o -type f -print | sort); do echo "$f=$(tr '\\n' ',' < $f)"; done; ls -la --time-style=+ | grep -v total`).trim()
const box = (n, more = '') => root(`cd /home/u/${W}/${n} && mkdir box && echo rows > box/data.txt && chown -R root: box && chmod 700 box${more}; ls -ld box`)
const dir = (n) => `/home/u/${W}/${n}`
// before: at the start; middle: after the second message; end: directly before the rewind
const CASES = {
  none: { notice: false },
  closed: { before: (n) => box(n), notice: true },
  opened: { before: (n) => box(n), end: (n) => root(`cd ${dir(n)} && chmod 755 box && echo later > box/later.txt && ls -la box`), notice: true, later: true },
  added: { middle: (n) => box(n), notice: true },
  drive: { path: DRIVE, before: () => { mkdirSync(join(DRIVE, 'box'), { recursive: true }); writeFileSync(join(DRIVE, 'a.txt'), 'base drive\n'); writeFileSync(join(DRIVE, 'box', 'data.txt'), 'rows\n'); for (const a of [['init', '-q', '-b', 'main'], ['add', 'a.txt'], ['-c', 'user.name=qa', '-c', 'user.email=qa@example.invalid', 'commit', '-qm', 'base']]) execFileSync('git', a, { cwd: DRIVE }); return icacls('/deny', '*S-1-1-0:(OI)(CI)(RX)') + ' | ' + files('drive') }, open: () => icacls('/remove:d', '*S-1-1-0'), notice: true }
}
async function chat(prompt) { let r; for (let i = 0; i < 3; i++) { r = await step('new chat ' + prompt, () => q.newChat(prompt), 700); if (!/NOCARD|NOCHAT/.test(J(r))) return; await q.shot(`no-card-${i}`); await q.esc(); await sleep(4000) } throw new Error('SETUP: no chat') }
async function one(n) {
  const c = CASES[n]; log(`\n##### ${n}`); if (c.before) log('folder ' + c.before(n)); const P = c.path ?? U(W, n), p = await add(P); if (!p?.id) throw new Error('SETUP: project not added ' + J(p)); log('agents on Windows ' + J(await js(`return !!(await g().updateProject('repo:'+A.id,{localWindowsRuntimePreference:{kind:'windows-host'}}))`, { id: p.id }))); await sleep(2000); await select(P); const had = agent().length
  await chat('turn-1 edit-1'); await sleep(3000); await step('say 2', () => q.say('turn-1 edit-2', 9000), 300); if (c.middle) log('folder ' + c.middle(n)); await step('say 3', () => q.say('turn-1 edit-3', 9000), 300); await sleep(4000)
  const used = files(n); log(`FILES before the rewind\n${used}\nagent\n${agent().slice(had).map((x) => x.slice(0, 200)).join('\n')}`); if (!/new-3\.txt=3/.test(used)) throw new Error('SETUP: the agent did not write three edits'); if (c.end) log('folder ' + c.end(n)); await q.shot(`${n}-before`)
  await js(`window.__seen=[];window.__look?.disconnect();const see=()=>{const t=document.body.innerText;if(t.includes(A.t)&&!window.__seen.length)window.__seen.push([Date.now(),[...document.querySelectorAll('*')].filter(e=>e.innerText?.includes(A.t)).pop()?.outerHTML.slice(0,300)])};window.__look=new MutationObserver(see);window.__look.observe(document.body,{childList:true,subtree:true,characterData:true});see();return 1`, { t: NOTICE })
  let early = null; const shots = (async () => { for (let i = 0; i < 40 && !early; i++) { await sleep(500); if (await js('return window.__seen.length').catch(() => 0)) early = await q.shot(`${n}-notice`).catch(String) } })()
  const r = await step('rewind chat and files to before edit-2', () => q.rewind('edit-2'), 1800); await shots; await sleep(3000); await q.shot(`${n}-after`); if (c.open) log('opened again ' + c.open()); const seen = await js('return window.__seen'), now = files(n), says = await js(`return document.body.innerText.split('\\n').filter(x=>/kept|restor|rewound|rewind/i.test(x)).slice(0,10)`); log(`FILES after the rewind\n${now}\nnotice ${J(seen)}, shot ${early}\nsays ${J(says)}`)
  const ran = r && !/^(NOBUTTON|NODIALOG)/.test([r].flat()[0]) && /true$/.test(String(r.files)); verdict(`${n}: the other files are rewound to before the second message`, ran ? /a\.txt=base[^\n]*edited 1,(\n|$)/m.test(now) && !/new-2|new-3/.test(now) && /new-1/.test(now) : null, { files: r?.files, dialog: r?.dialog })
  verdict(`${n}: the notice about kept files ${c.notice ? 'appears' : 'does not appear'}`, ran ? !!seen.length === c.notice : null, says); if (n !== 'none') verdict(`${n}: the closed folder is untouched`, ran ? now.includes('./box/data.txt=rows,') && (!c.later || now.includes('./box/later.txt=later,')) && (!!c.path || / root root .* box$/m.test(now)) : null, now.split('\n').filter((x) => /box/.test(x)))
}
export async function run() {
  try { await begin(TAG, W, Object.keys(CASES), async () => install()) } catch (e) { log('SETUP THREW ' + e.stack); await q.shot('threw-setup').catch(() => ''); process.exit(0) }
  for (const n of Object.keys(CASES)) try { await one(n) } catch (e) { log(`CASE ${n}: ${/^SETUP/.test(e.message) ? 'NO RESULT ' + e.message : 'THREW ' + e.stack}`); await q.shot(`threw-${n}`).catch(() => '') }
  await q.killApp().catch(() => ''); process.exit(0)
}
