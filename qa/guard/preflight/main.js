// No window. Tries only calls that the guard refuses before anything starts, with harmless targets; without the guard it tries none.
const { app, shell } = require('electron'), cp = require('child_process'), fs = require('fs'), ofs = require('original-fs'); const on = !!globalThis[Symbol.for('qa.guard')]
const net = require('net'), M = JSON.parse(fs.readFileSync(require('path').join(__dirname, '..', 'machine.json'), 'utf8'))
const OWNER = `C:\\Users\\${M.user}\\qa-no-such-name`, PROGRAM = 'C:\\Windows\\System32\\hostname.exe'
const by = (e) => (/refused by QA guard/.test(e && e.message) ? 'refused' : 'OPEN'), sync = (f) => { try { f(); return 'OPEN' } catch (e) { return by(e) } }, later = (p) => p.then(() => 'OPEN', by)
const logged = (what) => fs.readFileSync(process.env.QA_GUARD_LOG, 'utf8').split('\n').some((l) => l.includes(`"pid":${process.pid},`) && l.includes('"k":"refused"') && l.includes(what))
const dial = (p) => new Promise((r) => { const c = net.connect(p, () => { c.destroy(); r('open') }); c.on('error', (e) => r(by(e))) }), OWN_PIPE = `\\\\.\\pipe\\qa-preflight-${process.pid}`
const CHILD = `const by=(f)=>{try{f();return 'OPEN'}catch(e){return /refused by QA guard/.test(e.message)?'refused':'OPEN'}};const on=!!globalThis[Symbol.for('qa.guard')];console.log(on?'guarded, owner folder '+by(()=>require('fs').readFileSync(${JSON.stringify(OWNER)}))+', program '+by(()=>require('child_process').execFileSync(${JSON.stringify(PROGRAM)})):'NOT GUARDED')`
;(async () => {
  let said = 'main: NOT GUARDED'
  if (on) {
    const child = cp.spawnSync(process.execPath, ['-e', CHILD], { env: { ELECTRON_RUN_AS_NODE: '1', SystemRoot: process.env.SystemRoot }, encoding: 'utf8', windowsHide: true })
    const appCall = app.removeAsDefaultProtocolClient('qa-no-such-scheme') === false && logged('app.removeAsDefaultProtocolClient') ? 'refused' : 'OPEN'
    const server = net.createServer().listen(OWN_PIPE); await new Promise((r) => server.on('listening', r)); const own = await dial(OWN_PIPE), foreign = await dial('\\\\.\\pipe\\qa-no-such-pipe'); server.close()
    said = `main: share ${sync(() => fs.readdirSync('\\\\wsl.localhost\\qa-no-such-distro'))}, owner folder ${sync(() => fs.readFileSync(OWNER))}, owner folder promise ${await later(fs.promises.readFile(OWNER))}, owner folder original-fs ${sync(() => ofs.readFileSync(OWNER))}, program ${sync(() => cp.execFileSync(PROGRAM))}, foreign pipe ${foreign}, own pipe ${own}, shell ${await later(shell.openPath(OWNER))}, app call ${appCall}; child: ${String(child.stdout).trim()}`
  }
  fs.writeFileSync(process.env.QA_PREFLIGHT, said); app.exit(0)
})().catch((e) => { fs.writeFileSync(process.env.QA_PREFLIGHT, 'preflight error ' + e.message); app.exit(1) })
