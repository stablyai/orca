// #84058: files of the distro dropped on a Claude chat of its WSL host. Stand-in agent in the distro; the drop is a browser-level drag, not Explorer
import { mkdirSync, writeFileSync } from 'node:fs'
import { cases, verdict } from './mv.mjs'
import * as q from './lib.mjs'
import { app } from './repoint.mjs'
import { openIt } from './drafts.mjs'
import { hostProject } from './bridge-drop.mjs'
import { linuxAgent } from './paired.mjs'
import { cards, chat, drop, send } from './chat-parts.mjs'
import { png } from './png.mjs'
const { log, js, sleep, step } = q, short = (x, n = 2500) => JSON.stringify(x)?.slice(0, n)
const inside = (c) => q.wsl('-d', 'qarun', '-u', 'u', '--exec', 'bash', '-c', c).trim()
const sent = () => inside('tail -n 1 /opt/qa-agent/claude-stand-in-inputs.jsonl 2>/dev/null; true'), ran = () => inside(`grep '"ran"' /opt/qa-agent/claude-stand-in.jsonl | tail -n 1; true`)
const seen = async (t) => { const s = await chat(); await q.shot(t.replace(/\W+/g, '-')); log(`LOOK ${t}: ${short(s)}`); return s }
const failed = (s) => (s.notices ?? []).some((m) => /fail|could ?n.t|not attach/i.test(m))
async function go(alone) {
  const w = `d${Date.now().toString(36).slice(-4)}`, D = `/home/u/${w}`, U = (p) => `\\\\wsl.localhost\\qarun\\home\\u\\${w}\\${p}`, WIN = 'C:\\qadrop\\win.txt', PNG = 'C:\\qadrop\\pic.png'; mkdirSync('C:\\qadrop', { recursive: true }); writeFileSync(WIN, 'from windows\n'); writeFileSync(PNG, png(120, 60, [200, 30, 30]))
  q.hold('qarun'); linuxAgent(); await hostProject('chatdrop', w); log('files ' + inside(`cd ${D} && echo FIRST-TEXT > notes.md && mkdir -p stuff && echo in > stuff/in.txt && cp ${q.wp(PNG)} pic.png && echo second > cw/b.txt && git -C cw add -A && git -C cw -c user.name=qa -c user.email=qa@example.invalid commit -qm b; ls -R ${D} | head -30`))
  const made = await step('new chat', () => q.newChat('turn-1 edit-1'), 700); await sleep(5000); await cards(); const first = sent(); log('the agent in the distro was sent ' + first); if (!/edit-1/.test(first)) { await q.shot('no-chat'); throw new Error('SETUP: no chat with the stand-in in the distro ' + short(made, 300)) }
  if (!alone) {
  await drop([U('notes.md'), U('stuff'), U('pic.png'), WIN]); const a0 = await seen('a dropped'); log('send ' + short(await send('turn-1 dropped-a', 8000))); const a = sent(); await seen('a sent'); log('RESULT a, sent message ' + a)
  verdict('a: notes.md and the folder keep their Linux path', a.includes(`${D}/notes.md`) && a.includes(`${D}/stuff`) , a.slice(0, 1200)); verdict('a: the picture and the C: file are copies in the attachment store', !a.includes(`${D}/pic.png`) && /agent-session-attachments[^"]*win[^"/]*\.txt/.test(a) && (/agent-session-attachments[^"]*pic[^"/]*\.png/.test(a) || /"type":"image"/.test(a)), a.slice(0, 1200)); log('notices at the drop ' + short(a0.notices))
  const path = a.match(/\/[^\s"'<>()]*?notes[^\s"'<>()\\]*\.md/)?.[0]; inside(`echo SECOND-TEXT > ${D}/notes.md`); if (path) { await js(`composer()?.editor.commands.clearContent();return 1`); log('read again ' + short(await js(`const c=composer();c.editor.commands.insertContent('run: cat '+A.p);await zz(600);let q=c,b;for(let i=0;i<10&&!b;i++){q=q.parentElement;b=[...q.querySelectorAll('button')].find(b=>/^Send/.test(b.getAttribute('aria-label')||''))}b?.click();await zz(7000);return !!b`, { p: path }))) } const r = ran(); verdict('b: read again, the agent gets the new text', !path || !r.includes('cat ') ? null : /SECOND-TEXT/.test(r), [path, r])
  const chip = await q.click(q.rect(`[...document.querySelectorAll('[data-native-chat-scroll] a,[data-native-chat-scroll] button,[data-native-chat-scroll] [role=button],[data-native-chat-scroll] span')].filter(e=>e.getClientRects().length&&/^@?notes[^\\n]*\\.md$/.test(e.innerText.trim()))[0]`)); await sleep(6000); log(`RESULT c: chip ${chip}, then ${short(await js(`return {files:(g().openFiles||[]).map(f=>f.filePath),popups:pop(),editor:[...document.querySelectorAll('.monaco-editor .view-lines')].filter(e=>e.offsetParent).map(e=>e.innerText.slice(0,80)),notices:[...document.querySelectorAll('[data-sonner-toast]')].map(e=>e.innerText.slice(0,300)),said:(document.body.innerText.match(/[^\\n]*(Unable to load|not found|outside)[^\\n]*/gi)||[]).slice(0,4)}`))}`); await q.shot('c-chip'); await q.esc()
  await openIt(`${D}/cw`); await js(`const t=(g().unifiedTabsByWorktree[g().activeWorktreeId]||[]).find(t=>t.contentType==='agent-session');if(t)g().activateTab?.(t.id);await zz(4000);return t?.label`).then((x) => log('chat in front again ' + x))
  }
  await drop([U('notes.md')]); const d = await seen('d dropped'); const s = await send('turn-1 dropped-d', 8000), m = sent(); log('RESULT d, sent message ' + m); verdict('d: only notes.md: attached, no failure notice, Send works', /dropped-d/.test(m) && /notes/.test(m) && !failed(d) && !s.sendWasOff, [d.box, d.notices, s, m.slice(0, 500)]); log('d keeps the Linux path ' + m.includes(`${D}/notes.md`))
  if (alone) return
  await js(`await g().openFile({filePath:A.f,relativePath:'a.txt',worktreeId:g().activeWorktreeId,language:'plaintext',mode:'edit'});await zz(6000);return 1`, { f: `${D}/cw/a.txt` }); await drop([U('cw\\b.txt')], `[...document.querySelectorAll('.monaco-editor')].find(e=>e.offsetParent)`); const files = await js(`return (g().openFiles||[]).map(f=>f.filePath)`), copies = inside(`cd ${D}/cw; ls -A .orca/drops 2>/dev/null; git status --short; true`); await q.shot('e-editor'); verdict('e: a project file dropped on the editor opens in place', files.includes(`${D}/cw/b.txt`) && !/drops|b\.txt/.test(copies), [files, copies])
}
export async function run(alone = false) { app(); await cases(['files of the distro dropped on a chat', () => go(alone)]) }
