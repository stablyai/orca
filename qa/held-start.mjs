// #83860: a move pressed while an agent terminal of the project is between its first check and its shell. Five test plugins hold every agent start for about 9 s; claude is a stand-in that only writes when it began
import * as q from './lib.mjs'
import { app } from './repoint.mjs'
import { start } from './typing.mjs'
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
const { step, log, js, sleep } = q, TAG = 'held', short = (x, n = 1500) => JSON.stringify(x)?.slice(0, n), DIR = 'C:\\qaplug', SAID = join(DIR, 'said.txt'), N = 5
const root = (c) => q.wsl('-d', 'qarun', '-u', 'root', '--exec', 'bash', '-c', c).trim(), setup = (t) => { throw new Error('SETUP: ' + t) }
const DLG = `const dlg=()=>[...document.querySelectorAll('[role=dialog]')].find(x=>/Move project|Move .* to the/.test(x.innerText));`
const said = () => (existsSync(SAID) ? readFileSync(SAID, 'utf8').trim().split('\n').map((l) => l.split(' ')) : [])
const began = () => root('cat /tmp/qa-claude-starts 2>/dev/null').split('\n').filter(Boolean).map((l) => [Number(l.split(' ')[0]), l.split(' ').slice(1).join(' ')])
const plugins = async () => {
  const dirs = []
  for (let i = 1; i <= N; i++) {
    const d = join(DIR, 'wait' + i); mkdirSync(join(d, 'src'), { recursive: true }); dirs.push(d)
    writeFileSync(join(d, 'orca-plugin.json'), JSON.stringify({ manifestVersion: 2, id: 'wait' + i, name: 'Wait ' + i, version: '0.1.0', description: 'Holds an agent start', engines: { orca: '>=1.4.248' }, execution: 'trusted-worker', pluginApi: 1, main: 'src/worker.ts', contributes: { hooks: [{ event: 'agent.launch.before' }] } }, null, 2))
    writeFileSync(join(d, 'src', 'worker.ts'), `import { appendFileSync } from 'node:fs'\nexport default function activate(orca: any): void {\n  orca.hooks.on('agent.launch.before', async (event: any, next: any) => {\n    appendFileSync(${JSON.stringify(SAID)}, Date.now() + ' ${i} in ' + JSON.stringify(event.command) + '\\n')\n    await new Promise((r) => setTimeout(r, 1850))\n    appendFileSync(${JSON.stringify(SAID)}, Date.now() + ' ${i} out\\n')\n    return next(event)\n  })\n}\n`)
  }
  await js(`await g().updateSettings({pluginSystemEnabled:true});await zz(1500);await g().updateSettings({devPluginPaths:A.d});return 1`, { d: dirs })
  const list = () => js(`return (await window.api.plugins.list()).filter(p=>/wait\\d/.test(JSON.stringify([p.pluginKey,p.key,p.id])))`)
  let l = []; for (let i = 0; i < 30 && l.length < N; i++) { await sleep(2000); await js('return await window.api.plugins.refresh().then(()=>1,e=>String(e))').catch(() => ''); l = await list().catch(() => []) }
  log('plugins found ' + short(l, 3500)); if (l.length < N) setup('plugins not found: ' + short(await js('return (await window.api.plugins.list()).map(p=>[p.pluginKey??null,p.name??null,p.error??p.status??null])').catch(String), 3000))
  for (const p of l) log('approve ' + short(await js(`return await window.api.plugins.consent({pluginKey:A.k,reviewedFingerprint:A.f,decision:'approve'}).then(x=>(x||[]).filter(p=>p.pluginKey===A.k),e=>'ERR '+e.message)`, { k: p.pluginKey, f: p.consentFingerprint }), 900))
  await sleep(8000); log('plugins now ' + short(await list(), 3500))
}
const launch = (id) => js(`return await window.api.runtime.call({method:'agent.launch',params:{agent:'claude',surface:'terminal',target:{kind:'existing',worktree:'id:'+A.id}}}).catch(e=>'ERR '+e.message)`, { id })
const look = () => js(`${DLG}return {dialog:(dlg()||document.querySelector('[role=dialog],[role=alertdialog]'))?.innerText.replace(/\\n+/g,' | ').slice(0,700)??null,result:document.querySelector('[data-testid=wsl-move-result]')?.innerText??null,messages:[...document.querySelectorAll('[data-sonner-toast]')].map(e=>e.innerText.replace(/\\n+/g,' | ').slice(0,300)),paths:Object.values(g().worktreesByRepo).flat().map(x=>x.path).filter(p=>/cw$/.test(p)),terminals:Object.entries(g().tabsByWorktree||{}).filter(([k,v])=>/cw$/.test(k)&&v.length).map(([k,v])=>[k.replace(/^.*?::/,''),v.map(t=>[t.title,!!t.ptyId])])}`).catch((e) => ({ reloading: String(e).slice(0, 60) }))
async function one(w) {
  mkdirSync(DIR, { recursive: true })
  root(`printf '#!/bin/sh\\ncase "$*" in *--version*) echo "2.1.0 (Claude Code)"; exit 0;; esac\\necho "$(date +%%s%%3N) in $PWD" >> /tmp/qa-claude-starts\\nchmod 666 /tmp/qa-claude-starts 2>/dev/null\\necho STANDINCLAUDE\\nexec sleep 3600\\n' > /usr/local/bin/claude; chmod 755 /usr/local/bin/claude`); log('stand-in claude: ' + root('claude --version'))
  // plugin hooks need 1.4.248, main still calls itself 1.4.214
  { const f = join(q.root, 'package.json'), t = readFileSync(f, 'utf8'), v = JSON.parse(t).version; writeFileSync(f, t.replace(`"version": "${v}"`, '"version": "1.4.900"')); log(`version ${v} -> ${JSON.parse(readFileSync(f, 'utf8')).version}`) }
  await start(TAG, w); await plugins()
  const id = await js(`return Object.values(g().worktreesByRepo).flat().find(x=>x.path.endsWith(A.w+'\\\\cw'))?.id??null`, { w }); if (!id) setup('project not listed')
  // the dialog waits with its Move button ready, so the click comes at once
  const ready = await js(`${DLG}g().openSettingsPage();g().openSettingsTarget({pane:'servers',repoId:null,sectionId:'wsl-hosts'});await zz(3000);const b0=[...document.querySelectorAll('button')].find(b=>(b.getAttribute('aria-label')||'').startsWith('More actions for qarun'));if(!b0)return 'NO MENU BUTTON';b0.dispatchEvent(new PointerEvent('pointerdown',e0));b0.dispatchEvent(new PointerEvent('pointerup',e0));if(!document.querySelector('[role=menu]'))b0.click();await zz(900);const m0=[...document.querySelectorAll('[role=menuitem]')].find(x=>/^Move projects/.test(x.innerText));if(!m0)return 'NO ITEM '+pop();m0.dispatchEvent(new PointerEvent('pointerdown',e0));m0.dispatchEvent(new PointerEvent('pointerup',e0));if(document.querySelector('[role=menu]'))m0.click();await zz(6000);for(let i=0;i<80&&/Checking/.test(dlg()?.innerText||'');i++)await zz(500);const b=[...(dlg()?.querySelectorAll('button')||[])].find(b=>/^Move/.test(b.innerText));return {text:dlg()?.innerText.replace(/\\n+/g,' | '),button:b?[b.innerText,b.disabled]:null}`)
  log('dialog ' + short(ready)); await q.shot('dialog-ready'); if (!ready?.button || ready.button[1]) setup('the Move button is not ready')
  const n = said().length, t0 = Date.now(); let answer = null, answered = null; launch(id).then((x) => { answer = x; answered = Date.now() - t0 }, (e) => { answer = String(e); answered = Date.now() - t0 })
  while (said().length === n && Date.now() - t0 < 30000) await sleep(50); const first = said()[n]; if (!first) { await q.shot('no-hook'); setup(`no plugin was asked in 30 s; answer ${short(answer)}`) }
  const c = await q.click(`${DLG}const b=[...(dlg()?.querySelectorAll('button')||[])].find(b=>/^Move/.test(b.innerText)&&!b.disabled);if(!b)return null;const r=b.getBoundingClientRect();return [r.x+r.width/2,r.y+r.height/2]`), clicked = Date.now(); log(`agent asked for, first plugin ${Number(first[0]) - t0} ms later; Move ${c} ${clicked - Number(first[0])} ms after that`)
  const seen = []; let last = '', moved = null; for (let k = 0; Date.now() - clicked < 240000; k++) { const s = await look(), x = short(s, 2500); if (x !== last) { last = x; seen.push([Date.now() - clicked, x]); log(`  ${Date.now() - clicked} ms ${x}`) } if (k === 25) await q.shot('10-s-after-the-click').catch(() => ''); if (moved === null && s.paths?.includes(`/home/u/${w}/cw`)) moved = Date.now() - clicked; if ((moved !== null && Date.now() - clicked > moved + 25000) || (s.result && moved === null && Date.now() - clicked > 90000)) break; await sleep(400) }
  await q.shot('end').catch(() => ''); const held = said().slice(n), out = held.filter((x) => x[2] === 'out'), end = Number(out.at(-1)?.[0]), b = began()
  log('plugins said ' + short(held, 3000)); log(`launch answered after ${answered} ms: ${short(answer, 1800)}`); log('stand-in claude began ' + short(b.map(([t, x]) => [t - clicked, x])))
  const during = held.length > 0 && clicked < end; log(`HELD the start was held for ${end - Number(held[0]?.[0])} ms, Move was clicked ${end - clicked} ms before that ended`); if (!during || !/clicked/.test(String(c))) setup('the click was not made while the start was held')
  log(`RESULT move while an agent terminal is starting: ${moved === null ? 'the project did NOT move in ' + Math.round((Date.now() - clicked) / 1000) + ' s' : `the project moved ${moved} ms after the click, ${moved - (end - clicked)} ms after the start was let go`}; last look ${short(seen.at(-1), 2500)}`)
  log(`RESULT the agent: ${b.length ? b.map(([t, x]) => `began ${t - end} ms after the start was let go ${x}`).join('; ') : 'never began'}`)
  log('claude running ' + root('pgrep -af "[s]leep 3600" ; for p in $(pgrep -f "[s]leep 3600"); do readlink /proc/$p/cwd; done').replaceAll('\n', ' ; '))
  for (const f of readdirSync(q.out).filter((f) => f.startsWith('app-'))) log(`${f}: ` + readFileSync(join(q.out, f), 'utf8').split('\n').filter((l) => /wsl-move|plugin/i.test(l)).slice(-25).join('\n').slice(0, 4000))
}
export async function run() { app(); try { await one(`h${Date.now().toString(36).slice(-4)}`) } catch (e) { log('VERDICT NO RESULT | THREW ' + e.stack); await q.shot('threw').catch(() => '') } await q.killApp().catch(() => ''); process.exit(0) }
