// #84042: an offline WSL project always shows its way out. Cards dismissed, sidebar ungrouped, no host, distro stopped:
// open the workspace, press Move in the strip, and the project works on the host with its unsaved text and a terminal.
// Needs the shared qa library beside it (mv, bridge-drop, released) and distro qarun without an Orca host.
import { L, U, add, begin, cases, dlg, js, log, off, openIt, q, settled, start, step, sums, text, verdict } from './mv.mjs'
import { answers } from './bridge-drop.mjs'
import { asPrerelease } from './released.mjs'

const TAG = 'wo', W = 'wayout', KEPT = 'KEPT-UNSAVED', OFFLINE = { ...off, ORCA_QA_WSL_BRIDGE_OFFLINE: 'on' }
const STRIP = `[...document.querySelectorAll('[data-wsl-bridge-offline-strip]')].find(e=>e.getClientRects().length)`
const CARDS = `[...document.querySelectorAll('button')].filter(b=>/^(Not now|Dismiss)$/.test(b.innerText.trim())&&b.getClientRects().length)`
const strip = () => js(`const e=${STRIP};return e?{text:e.innerText.replace(/\\n+/g,' | '),buttons:[...e.querySelectorAll('button')].map(b=>(b.innerText.trim()||b.getAttribute('aria-label'))+(b.disabled?' [disabled]':''))}:null`)
const hosts = () => js(`return (await window.api.runtimeEnvironments.wslHosts.getStatuses()).map(x=>[x.distro,x.state])`)
const repos = () => js(`return g().repos.map(r=>[r.path,r.executionHostId||'local'])`)
const marks = () => js(`return [...document.querySelectorAll('[data-repo-wsl-bridge-offline],[data-worktree-card-wsl-offline-indicator]')].filter(e=>e.getClientRects().length).length`)
const body = () => js(`const err=[...document.querySelectorAll('[data-terminal-error-toast]')].filter(e=>e.getClientRects().length).map(e=>e.innerText);return {err,issue:/file an issue|report (this|an) issue/i.test(document.body.innerText),retry:[...document.querySelectorAll('button')].filter(b=>/^Retry$/.test(b.innerText.trim())&&b.getClientRects().length).length,refusals:(document.body.innerText.match(/opened from Windows are offline/g)||[]).length}`)
const tab = (re) => q.click(`const e=[...document.querySelectorAll('[role=tab],[data-tab-id]')].find(e=>e.offsetParent&&new RegExp(A.re,'i').test(e.innerText));if(!e)return [...document.querySelectorAll('[data-tab-id]')].map(e=>e.innerText).join();const r=e.getBoundingClientRect();return [r.x+r.width/3,r.y+r.height/2]`, { re })
const up = () => q.running().split(',').includes('qarun')
async function until(read, ms) { for (const t = Date.now(); Date.now() - t < ms; await q.sleep(700)) { const v = await read().catch(() => null); if (v) return v } return null }
const setup = (why) => { throw new Error('SETUP: ' + why) }

async function wayOut() {
  await begin(TAG, W, ['cw']); await add(U(W, 'cw'))
  if ((await hosts()).some(([d]) => /^qarun$/i.test(d))) setup('qarun already has a host')
  log('editor ' + await q.click(q.rect(`[...document.querySelectorAll('.monaco-editor .view-lines')].find(e=>e.offsetParent)`))); await q.type(KEPT + ' '); await q.sleep(4000)
  if (!JSON.stringify(await text()).includes(KEPT)) setup('the text was not typed')
  // q.basics turns WSL hosts off; a real install has them on, and Move is only offered then
  log('WSL hosts on ' + await js(`await g().updateSettings({experimentalWslHosts:true});await zz(2000);return g().settings.experimentalWslHosts`))
  const files = sums(W); await step('quit', () => q.quitApp()); asPrerelease()

  await step('start, projects offline', () => q.startApp(TAG, OFFLINE)); await q.sleep(8000)
  if (!(await js('return g().wslBridgeOffline===true'))) setup('the app does not report the bridge as offline')
  await js(`g().setActiveView('terminal');g().setGroupBy('none');await zz(2000);return 1`)
  let cards = 0; for (let i = 0; i < 8; i++) { log('card ' + await js(`const b=${CARDS}[0];return b?b.innerText+' on: '+(b.closest('[data-testid]')??b.parentElement.parentElement).innerText.replace(/\\n+/g,' | ').slice(0,250):'none'`)); const c = await q.click(q.rect(`${CARDS}[0]`)); if (!/clicked/.test(c)) break; cards++; await q.sleep(1500) }
  const left = await js(`return ${CARDS}.length`); verdict('every card was dismissed', cards ? left === 0 : null, { dismissed: cards, left })
  await step('stop qarun', () => q.stopDistro('qarun')); if (up()) setup('qarun does not stay stopped')

  const t0 = Date.now(), mark = await until(async () => (await marks()) >= 1, 30000); await q.shot('mark-before-click'); verdict('ungrouped sidebar: the card has the offline mark before the workspace is opened', !!mark, `${Date.now() - t0} ms, ${await marks()}`)
  const row = await q.click(`const w=Object.values(g().worktreesByRepo).flat().find(w=>/wayout/.test(w.path));const e=[...document.querySelectorAll('[data-worktree-id]')].find(e=>e.dataset.worktreeId===w?.id&&e.getClientRects().length);if(!e)return 'no row for '+w?.id;const r=e.getBoundingClientRect();return [r.x+r.width/3,r.y+r.height/2]`)
  log('workspace row ' + row); await q.sleep(3000); verdict('the card has the mark while the workspace is open', (await marks()) >= 1, String(await marks()))
  const ready = await until(async () => { const s = await strip(); return s?.buttons.some((b) => /^Move to qarun host/.test(b)) && s }, 30000); await q.shot('strip')
  verdict('the open workspace shows the strip with Move', !!ready, ready ?? await strip()); if (!ready) return

  log('terminal tab ' + await tab('@|Terminal|bash|PowerShell')); await q.sleep(5000); const term = { ...await body(), red: await js(`return [...document.querySelectorAll('*')].some(e=>e.children.length===0&&e.innerText?.trim()==='Terminal error'&&e.getClientRects().length)`) }; await q.shot('strip-terminal')
  verdict('terminal: strip there, no issue line, refusal not repeated', !!(await strip()) && !term.issue && !term.red && term.err.length === 0 && term.retry === 0, term)
  const red = async () => ({ ...await body(), red: await js(`return [...document.querySelectorAll('*')].filter(e=>e.children.length===0&&e.innerText?.trim()==='Terminal error'&&e.getClientRects().length).length`), panes: await js(`return [...document.querySelectorAll('.xterm')].filter(e=>e.getClientRects().length).length`), tabs: await js(`return [...document.querySelectorAll('[data-tab-id]')].filter(e=>e.getClientRects().length).map(e=>e.innerText.trim().slice(0,30))`), strip: !!(await strip()) })
  const clean = (x) => x.strip && !x.issue && !x.red && x.err.length === 0 && x.retry === 0
  log('split ' + await q.click(q.rect(`[...document.querySelectorAll('button')].find(b=>b.getClientRects().length&&/^Split/.test(b.getAttribute('aria-label')||''))`))); await q.sleep(9000)
  if (await js(`return document.querySelectorAll('[role=menuitem]').length>0`)) { log('split menu ' + await q.click(q.rect(`[...document.querySelectorAll('[role=menuitem]')].find(e=>/^Split (pane )?(right|terminal)|^Right/i.test(e.innerText.trim()))`))); await q.sleep(9000) }
  const two = await red(); await q.shot('split-terminal'); verdict('split terminal: strip there, no red error in either pane', two.panes >= 2 ? clean(two) : null, two)
  const count = two.tabs.length; log('plus ' + await q.click(q.rect(`[...document.querySelectorAll('button')].find(b=>b.getClientRects().length&&/^(New tab|Add tab|New terminal|Open new)/i.test(b.getAttribute('aria-label')||''))`))); await q.sleep(2000); await q.shot('new-tab-menu')
  if (await js(`return document.querySelectorAll('[role=menuitem]').length>0`)) log('Terminal ' + JSON.stringify(await js(`return [...document.querySelectorAll('[role=menuitem]')].map(e=>e.innerText.replace(/\\n+/g,' '))`)) + await q.click(`const m=[...document.querySelectorAll('[role=menuitem]')].find(e=>/^(WSL|Terminal)/.test(e.innerText.trim())&&!/Agent|Split/.test(e.innerText));if(!m)return null;const r=m.getBoundingClientRect();return [r.x+Math.min(22,r.width/2),r.y+r.height/2]`)) // the icons share one wide row, the terminal is the first; await q.sleep(9000)
  const next = await red(); await q.shot('second-terminal'); verdict('second terminal tab: strip there, no red error', next.tabs.length > count && !next.tabs.some((x) => /Emulator|Browser/.test(x)) ? clean(next) : null, next)
  log('file tab ' + await tab('a\\.txt')); await q.sleep(5000); const EDITOR = `[...document.querySelectorAll('*')].filter(e=>e.getClientRects().length&&/^Unable to load file/.test(e.innerText?.trim()||'')).at(0)`, file = { ...await body(), editor: await js(`return ${EDITOR}?.innerText.replace(/\\n+/g,' | ').slice(0,400)??'NO ERROR CARD'`) }, shown = file.editor; await q.shot('strip-file')
  verdict('file: strip there, no Retry', !!(await strip()) && /^Unable/.test(file.editor) && file.retry === 0, file); verdict('the unsaved text can be read', JSON.stringify(shown).includes(KEPT), shown)
  await q.sleep(60000); verdict('nothing started qarun or added a host in a minute', !up() && !(await hosts()).some(([d]) => /^qarun$/i.test(d)), [q.running(), await hosts()])

  log('Move in the strip: ' + await q.click(q.rect(`[...(${STRIP})?.querySelectorAll('button')||[]].find(b=>/^Move to qarun host/.test(b.innerText.trim())&&!b.disabled)`)))
  await q.sleep(1500); log('strip while the host is set up ' + JSON.stringify(await strip())); await q.shot('setting-up')
  const opened = await until(dlg, 300000), ask = opened && await settled(); await q.shot('dialog'); log('DIALOG ' + JSON.stringify(ask))
  verdict('that click sets up the host and opens the move with this project', !!ask && ask.rows.length > 0, ask ?? await js(`return [...document.querySelectorAll('[data-sonner-toast]')].map(e=>e.innerText)`)); if (!ask) return
  const moved = await start(); await q.shot('moved')
  const listed = await until(async () => { const r = await repos(); return r.some(([p, h]) => p === L(W, 'cw') && /wsl/.test(h)) && r }, 60000)
  verdict('the project is on the host, no longer on Windows', !!listed && !listed.some(([p]) => p === U(W, 'cw')), [moved, listed ?? await repos()])

  await q.leaveSettings(); await openIt(L(W, 'cw')); await q.sleep(4000)
  verdict('the strip and the mark are gone without a restart', !(await strip()) && (await marks()) === 0, [await strip(), await marks()])
  log('file tab ' + await tab('a\\.txt')); await q.sleep(4000); const after = await text(); await q.shot('text-after')
  verdict('the unsaved text is still there', JSON.stringify(after).includes(KEPT), after)
  verdict('files in the distro are unchanged', sums(W) === files, [files, sums(W)])
  log('terminal tab ' + await tab('@|Terminal|bash')); await q.sleep(4000); const answer = await answers(); await q.shot('terminal-after')
  verdict('its terminal answers', !!answer && !/error/i.test(String(answer)), String(answer))
}

export async function run() { await cases(['way out of an offline project', wayOut]) }
