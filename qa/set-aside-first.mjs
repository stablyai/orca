// #83596 (from #83063's script): "Set aside old server files?" acts on the distro it names (named), is not swallowed by another Add (joined), and says when it did not finish (reload). No agent involved
import * as q from './lib.mjs'
import { app } from './repoint.mjs'
const { step, log, js, sleep, guest } = q, OFF = { ORCA_WSL_MOVE_AUTO: '0' }, short = (x, n = 3000) => JSON.stringify(x)?.slice(0, n), up = (d) => q.running().split(',').includes(d), left = (d, what) => guest(d, 'guest-leftovers.sh', what)
const HOSTS = `window.api.runtimeEnvironments.wslHosts`, IN = `[...document.querySelectorAll('[data-settings-section="wsl-hosts"] button')]`, DLG = `[...document.querySelectorAll('[role=dialog] button')]`
const hosts = () => js(`return (await ${HOSTS}.getStatuses()).map(x=>({distro:x.distro,state:x.state,left:!!x.leftoverServerFiles,detail:x.detail?.slice(0,200)}))`)
const listed = () => js(`return (await ${HOSTS}.listDistros()).map(x=>[x.name,x.state,!!x.environmentId])`)
const screen = () => js(`return [...document.querySelectorAll('[role=dialog],[role=alertdialog],[data-sonner-toast]')].map(e=>e.innerText.replace(/\\s*\\n+\\s*/g,' | ').slice(0,600))`)
/** the open question, or null: the distro it names, its error line, whether its button can be pressed */
const question = () => js(`const d=[...document.querySelectorAll('[role=dialog]')].find(e=>/Set aside old server files\\?/.test(e.innerText));if(!d)return null;const b=[...d.querySelectorAll('button')].find(b=>/^Set aside and connect$/.test(b.innerText.trim()));return {names:(d.innerText.match(/qa(run|stop)/)||[])[0]??null,says:d.querySelector('[role=alert]')?.innerText??null,canPress:!!b&&!b.disabled}`)
const press = async (sel, n = 25) => { let c; for (let i = 0; i < n; i++) { c = await q.click(q.rect(sel)); if (/clicked/.test(String(c))) break; await sleep(400) } return c }
const until = async (f, ms, every = 250) => { for (const t = Date.now(); Date.now() - t < ms; await sleep(every)) { const v = await f(); if (v) return v } return null }
const CONFIRM = `${DLG}.find(b=>/^Set aside and connect$/.test(b.innerText.trim())&&!b.disabled)`
const setup = (why) => { throw new Error('SETUP: ' + why) }
const stop = async (d) => { for (let i = 0; i < 4 && up(d); i++) await step(`stop ${d}`, () => q.stopDistro(d)); if (up(d)) setup(`${d} does not stay stopped`) }
const settings = () => js(`g().openSettingsPage();g().openSettingsTarget({pane:'servers',repoId:null,sectionId:'wsl-hosts'});await zz(3500);return document.querySelector('[data-settings-section="wsl-hosts"]')?.innerText.replace(/\\n+/g,' | ').slice(0,700)`)
/** both distros as new, then a first start of Orca with a home of its own */
async function fresh(tag) { for (const d of ['qarun', 'qastop']) { q.hold(d); log(`${d} cleaned: ${left(d, 'clean')}`); await stop(d) } const r = await step('start app', () => q.startApp(tag, OFF)); if (!/page up/.test(String(r))) setup('Orca did not start'); await step('settings', q.basics); await js(`await g().updateSettings({experimentalWslHosts:true});await zz(2500);return 1`) }
const plant = (d) => { q.hold(d); const n = left(d, 'plant').trim(); log(`${d}: leftover files planted, silent program listening ${n}`); if (n !== '1') setup('nothing listens in ' + d) }
const cases = {
  /** #83596: nothing was ever installed; the first Add is refused over planted files, must offer to set them aside, and doing so adds the host */
  async first(tag) {
    await fresh(tag); plant('qarun'); log('host section ' + await settings()); const at = [await press(`${IN}.find(b=>/^Add WSL distro$/.test(b.innerText.trim())&&!b.disabled)`), await press(`document.querySelector('#add-wsl-distro:not([disabled])')`), await press(`[...document.querySelectorAll('[role=option]')].find(e=>/^qarun/.test(e.innerText.trim()))`)]
    await until(() => js(`return !document.querySelector('[data-slot=select-content]')`), 40000); await sleep(500); at.push(await press(`${DLG}.filter(b=>/^Add( |$)/.test(b.innerText.trim())&&!b.disabled).pop()`)); log('chosen and added, clicks ' + short(at))
    const ASIDE = `${DLG}.find(b=>/^Set aside old server files/.test(b.innerText.trim())&&!b.disabled)`, refused = () => js(`return [...document.querySelectorAll('[role=dialog]')].some(e=>/could not prove/.test(e.innerText))`)
    if (!await until(async () => await js(`return !!${ASIDE}`) || await refused(), 240000, 1000)) { await q.shot('first-no-answer'); setup('Add neither offered nor was refused: ' + short(await screen())) }
    await sleep(1500); await q.shot('first-refused'); const offered = await js(`return !!${ASIDE}`); log(`RESULT first, refused Add: the button is ${offered ? 'OFFERED' : 'MISSING'} | ${short(await screen())}`); if (!offered) return
    log('question opened ' + await press(ASIDE)); await sleep(1000); log('silent program ended: ' + left('qarun', 'quiet')); const c = await press(CONFIRM), ready = await until(async () => (await hosts())?.some?.((x) => x.distro === 'qarun' && x.state === 'ready'), 300000, 1000); await sleep(1500); await q.shot('first-end')
    log(`RESULT first, set aside: ${c}, qarun ${ready ? 'ADDED AND READY' : 'NOT READY'}; hosts ${short(await hosts())}; on screen ${short(await screen())}; ${left('qarun', 'look')}`)
  }
}
export async function run(...names) { app(); let i = 0; for (const n of names) { log(`##### ${n}`); try { await cases[n](`sa${++i}${Date.now().toString(36).slice(-4)}`) } catch (e) { log(`RESULT ${n}: ` + (/SETUP/.test(e.message) ? e.message : 'THREW ' + e.stack)); await q.shot('threw-' + n).catch(() => '') } try { await q.quitApp() } catch {} await q.killApp().catch(() => ''); for (const d of ['qarun', 'qastop']) if (up(d)) log(`${d}: ${left(d, 'quiet')}`) } process.exit(0) }
