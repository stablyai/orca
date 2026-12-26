// New projects while \\wsl.localhost projects are offline: WSL folders go to the distro's host, Windows folders seen
// through a distro are saved as C:\. Needs the shared qa2 library beside it, distros qarun and qastop, and a build.
// `run` = offline cases, then one control with the bridge as on main. Synthetic folders only; nothing shuts WSL down.
import { existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { U, L, add, begin, cases, js, kill, log, off, q, step, verdict } from './mv.mjs'
import { asPrerelease } from './released.mjs'

const TAG = 'ap', W = 'addp', ROOT = 'C:\\qaadd', OFFLINE = { ...off, ORCA_QA_WSL_BRIDGE_OFFLINE: 'on' }
const REPOS = ['saved', 'newhost', 'onhost', 'cli', 'm1', 'm2', 'fresh', 'src']
const NOT_HERE = (path) => `Orca can't add projects in WSL distro 'qarun' from Windows anymore. Add ${path} on the qarun host instead. No qarun host yet? In Orca on the Windows PC, choose Add Project and pick this folder.`
const share = (path, distro = 'qarun') => `\\\\wsl.localhost\\${distro}\\mnt\\c\\qaadd\\${path}`
const inDistro = (script) => q.wsl('-d', 'qarun', '-u', 'u', '--', 'bash', '-c', script)
const has = (text, part) => String(typeof text === 'string' ? text : JSON.stringify(text)).includes(part)
const J = (value) => JSON.stringify(value)

const repos = () => js(`await g().fetchReposForAllHosts?.();return g().repos.map(r=>[r.path,r.executionHostId||'local'])`)
// Git answers C:/..., so Orca saves Windows repositories with forward slashes
const norm = (path) => String(path).replaceAll('/', '\\').toLowerCase()
const at = async (path) => (await repos()).filter(([saved]) => norm(saved) === norm(path)).map(([, host]) => host)
const dialog = () => js(`const d=[...document.querySelectorAll('[role=dialog]')].find(e=>e.getClientRects().length);return d?{text:d.innerText.replace(/\\n+/g,' | '),buttons:[...d.querySelectorAll('button')].filter(b=>b.innerText.trim()).map(b=>b.innerText.trim())}:null`)
const toasts = () => js(`return [...document.querySelectorAll('[data-sonner-toast]')].map(e=>e.innerText.replace(/\\n+/g,' | '))`)
const button = (name) => q.click(q.rect(`[...document.querySelectorAll('[role=dialog] button')].find(b=>b.innerText.trim()===${J(name)}&&!b.disabled)`))
async function until(read, ms = 60000) { let value; for (const t = Date.now(); Date.now() - t < ms; await q.sleep(800)) { value = await read().catch(() => null); if (value) return value } return null }
/** what a drop or the folder picker hands to the dialog; the native picker itself cannot be driven here */
const drop = (path) => js(`g().closeModal();await zz(500);g().openModal('add-repo',{droppedLocalPath:A.path});return 1`, { path })
const pick = (paths) => js(`g().closeModal();await zz(500);g().openModal('add-repo',{entryRequest:{id:Date.now(),kind:'picked-local-paths',hostId:'local',paths:A.paths}});return 1`, { paths })
/** the call the clone and create steps of the dialog make */
const api = (name, args) => js(`try{const r=await window.api.repos[A.name](A.args);return r}catch(e){return {thrown:String(e.message)}}`, { name, args })

function cli(...args) {
  return q.sh('node', [join(q.root, 'out/cli/index.js'), ...args], 90000)
}
// an unpackaged build keeps its data here whatever --user-data-dir says
const cliEnv = () => { process.env.ORCA_USER_DATA_PATH = join(q.dataDir(TAG), 'orca-dev') }

async function startOffline() {
  await step('start, WSL projects offline', () => q.startApp(TAG, OFFLINE)); await q.sleep(8000)
  if (!(await js('return g().wslBridgeOffline===true'))) throw new Error('SETUP: the app does not report the bridge as offline')
}

async function offlineNoHost() {
  // the first add right after the start, then at once again: the project list is cached for 2 s
  const first = await js(`const a=await window.api.repos.add({path:A.p});const b=await window.api.repos.add({path:A.p});return [a,b]`, { p: U(W, 'fresh') })
  verdict('a WSL folder is refused twice in a row, within the 2 s cache', Array.isArray(first) && first.every((r) => r?.error === NOT_HERE(L(W, 'fresh'))), first)
  verdict('it was not saved', !(await at(U(W, 'fresh'))).length, await repos())

  const again = await js(`return window.api.repos.add({path:A.p})`, { p: U(W, 'saved') })
  verdict('a project saved earlier is found, not refused', again?.repo?.path === U(W, 'saved'), again)
  verdict('and is saved once', (await at(U(W, 'saved'))).length === 1, await repos())

  const command = cli('repo', 'add', '--path', U(W, 'cli')); log('CLI ' + command)
  verdict('orca repo add: refused, says where to add it', has(command, NOT_HERE(L(W, 'cli'))) && /exit [1-9]/.test(command), command)
  verdict('without a host the CLI names no command', !has(command, '--environment'), command)

  const listing = () => inDistro(`cd ~/${W} && find . -maxdepth 1 | sort | tr '\\n' ' '`); const before = listing()
  const cloned = await api('clone', { url: `${ROOT}\\src`, destination: U(W, ''), folderName: 'cloned' })
  verdict('clone into WSL is refused', has(cloned, NOT_HERE(L(W, 'cloned')).slice(0, 60)), cloned)
  const created = await api('create', { parentPath: U(W, '').replace(/\\$/, ''), name: 'created', kind: 'git' })
  verdict('create in WSL is refused', has(created, "Orca can't add projects in WSL distro 'qarun'"), created)
  const after = listing(); verdict('neither wrote anything in the distro', before === after, [before, after])

  for (const distro of ['qarun', 'qastop']) log(`ADD THROUGH ${distro} ` + J(await js(`return window.api.repos.add({path:A.p})`, { p: share('win', distro) })))
  verdict('a Windows folder picked through either distro is saved once, as C:\\', (await at(`${ROOT}\\win`)).join() === 'local' && !(await repos()).some(([p]) => /mnt\\c\\qaadd\\win/.test(norm(p))), await repos())
  const gone = await js(`return window.api.repos.add({path:A.p})`, { p: share('not-there') })
  verdict('a Windows folder that is not there names its C:\\ path', gone?.error === "Orca can't open Windows folders through WSL distro 'qarun' anymore. Add C:\\qaadd\\not-there instead.", gone)
  const made = await api('create', { parentPath: share('parent'), name: 'made', kind: 'git' })
  verdict('create through the distro lands on C:\\', norm(made?.repo?.path) === norm(`${ROOT}\\parent\\made`) && existsSync(`${ROOT}\\parent\\made\\.git`), made)
  const cloneWin = await api('clone', { url: `${ROOT}\\src`, destination: share('parent'), folderName: 'cloned' })
  verdict('clone through the distro lands on C:\\', norm(cloneWin?.path) === norm(`${ROOT}\\parent\\cloned`) && existsSync(`${ROOT}\\parent\\cloned\\.git`), cloneWin)

  await pick([U(W, 'm1'), `${ROOT}\\two`, U(W, 'm2')]); const notice = await until(async () => (await toasts()).find((t) => /WSL folder/.test(t)), 40000); await q.sleep(5000); await q.shot('several')
  verdict('several folders: the notice counts the WSL ones', has(notice, "2 WSL folders weren't added") && has(notice, 'Add them one at a time. Orca then offers the host for each.'), notice)
  verdict('the Windows folder was added, the WSL ones were not', (await at(`${ROOT}\\two`)).length === 1 && !(await at(U(W, 'm1'))).length && !(await at(U(W, 'm2'))).length, await repos())
}

async function newHost() {
  await drop(U(W, 'newhost')); const offer = await until(async () => { const d = await dialog(); return d?.buttons.includes('Run as host') && d }); await q.shot('offer-new'); log('DIALOG ' + J(offer))
  verdict('the dialog offers only the host', !!offer && has(offer.text, 'Run qarun as a host to add this folder') && has(offer.text, 'Orca no longer opens WSL folders from Windows.') && !offer.buttons.some((b) => /this computer/i.test(b)), offer)
  if (!offer) return
  log('Run as host: ' + await button('Run as host'))
  const host = await until(async () => (await at(L(W, 'newhost')))[0], 300000); await q.sleep(4000); await q.shot('added-new')
  verdict('one click: the host is set up and the folder added on it', /wsl/.test(host ?? ''), [host, await repos(), await dialog(), await toasts()])
  verdict('nothing was saved on this computer', !(await at(U(W, 'newhost'))).length)
}

async function existingHost() {
  await drop(U(W, 'onhost')); const offer = await until(async () => { const d = await dialog(); return d?.buttons.includes('Add on host') && d }); await q.shot('offer-existing'); log('DIALOG ' + J(offer))
  verdict('with a host the dialog offers only that host', !!offer && has(offer.text, 'Add this folder on the qarun host') && !offer.buttons.some((b) => /this computer/i.test(b)), offer)
  if (!offer) return
  log('Add on host: ' + await button('Add on host')); const host = await until(async () => (await at(L(W, 'onhost')))[0], 90000); await q.shot('added-existing')
  verdict('one click adds the folder on the host', /wsl/.test(host ?? ''), [host, await repos(), await dialog(), await toasts()])

  // closing the dialog must not leave an add behind for the next time it opens
  await drop(U(W, 'm1')); await until(async () => (await dialog())?.buttons.includes('Add on host')); await js('g().closeModal();return 1'); await q.sleep(1500)
  await js(`g().openModal('add-repo');return 1`); await q.sleep(6000); verdict('a dialog closed without a choice adds nothing later', !(await at(L(W, 'm1'))).length, await repos()); await js('g().closeModal();return 1')

  const command = cli('repo', 'add', '--path', U(W, 'cli')); log('CLI ' + command)
  verdict('the CLI names the command for the saved host', has(command, `orca repo add --path ${L(W, 'cli')} --environment`), command)
  const next = cli('repo', 'add', '--path', L(W, 'cli'), '--environment', 'qarun (WSL)'); log('CLI next ' + next)
  verdict('that command adds the project', !/exit [1-9]/.test(next), next)
}

async function control() {
  await step('start, bridge as on main', () => q.startApp(TAG, off)); await q.sleep(8000)
  verdict('control: the bridge is not offline', (await js('return g().wslBridgeOffline')) === false)
  await drop(U(W, 'm2')); const offer = await until(async () => { const d = await dialog(); return d?.buttons.some((b) => /this computer/i.test(b)) && d }, 40000); await q.shot('control'); log('DIALOG ' + J(offer))
  verdict('control: the dialog still offers this computer', !!offer && has(offer.text, '(recommended)'), offer)
  await js('g().closeModal();return 1')
  const added = await js(`return window.api.repos.add({path:A.p})`, { p: U(W, 'm2') })
  verdict('control: the WSL folder is added as before', added?.repo?.path === U(W, 'm2'), added)
}

export async function run() {
  cliEnv()
  if (!existsSync(join(q.root, 'out/cli/index.js'))) log('build cli: ' + q.sh('cmd.exe', ['/d', '/c', `cd /d ${q.root} && pnpm build:cli`], 600000).slice(-300))
  await begin(TAG, W, REPOS, () => {
    for (const dir of ['win', 'two', 'src', 'parent']) mkdirSync(join(ROOT, dir), { recursive: true })
    for (const dir of ['win', 'two', 'src']) log(q.ps(`Set-Location ${ROOT}\\${dir}; Set-Content a.txt 'base ${dir}'; git init -q -b main; git add -A; git -c user.name=qa -c user.email=qa@example.invalid commit -qm base`))
  })
  await add(U(W, 'saved')); await kill(); asPrerelease()
  await cases(
    ['offline, no host', async () => { await startOffline(); await offlineNoHost(); await newHost(); await existingHost() }],
    ['control, bridge online', control]
  )
}
