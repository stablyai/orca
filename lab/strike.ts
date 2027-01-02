/* strike.ts EXE: a real Bun daemon that writes its run file, never answers and then freezes; what is left after the launcher gives up. */
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs'
import { setAppEnvironment } from '../src/shared/app-lifecycle/app-environment'
import { launchDaemonChild } from '../src/main/daemon/launch/daemon-launched-child'
const H = mkdtempSync(`${process.env.HOME}/.cache/blp/st-`), dir = `${H}/daemon`
mkdirSync(dir, { mode: 0o700 }); writeFileSync(`${dir}/t`, 'tok', { mode: 0o600 })
const wrap = `${H}/wrap`; writeFileSync(wrap, `#!/bin/sh\n${process.env.STOP ? '(sleep 2; kill -STOP $$) &\n' : ''}exec env -u NODE_CHANNEL_FD ${process.argv[2]} "$@"\n`); chmodSync(wrap, 0o755)
process.env.ORCA_DAEMON_JIT_RUNTIME = wrap
setAppEnvironment({ getPath: () => H, getAppPath: () => H, getVersion: () => '0', isPackaged: () => false, onWillQuit: () => {}, exit: () => {}, getAppMetrics: () => [] })
const c = new AbortController(); setTimeout(() => c.abort(), 1000)
const t = Date.now()
await launchDaemonChild({ entryPath: `${H}/daemon-entry.js`, forkEntryPath: `${H}/daemon-entry.js`, userDataPath: H, socketPath: `${dir}/s`, tokenPath: `${dir}/t`, pidPath: `${dir}/p`, launchNonce: 'x', macosLoginSessionWatch: false }, c.signal).catch((e) => console.log('launch:', String(e).split('\n')[0]))
console.log(Date.now() - t, 'ms; run files left:', readdirSync(dir).filter((n) => n.startsWith('bun-daemon-run-')).length)
process.exit(0)
