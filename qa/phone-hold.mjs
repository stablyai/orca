// #83226: the start of a phone hold on real Windows. First the PR's own tests, then the module itself in two separate processes on a real folder. Synthetic times only
import { spawnSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import * as q from './lib.mjs'
import { app } from './repoint.mjs'
const { log } = q, run = (c, ms) => { const r = spawnSync(c, { cwd: q.root, shell: true, encoding: 'utf8', timeout: ms, windowsHide: true, maxBuffer: 1 << 28, env: { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0' } }); return { code: r.status, out: `${r.stdout ?? ''}\n${r.stderr ?? ''}` } }
app(); log(`platform ${process.platform}, node ${process.version}`)
const dir = join(q.tmp, 'phone-hold'), ud = join(dir, 'user-data'), bun = join(q.root, 'node_modules', 'bun', 'bin', 'bun.exe'); mkdirSync(ud, { recursive: true })
writeFileSync(join(dir, 'hold.ts'), `import { PhoneHoldStart } from ${JSON.stringify(join(q.root, 'src', 'main', 'ipc', 'wsl', 'wsl-move-phone-hold-start.ts'))}
const h = new PhoneHoldStart(process.argv[2]); await h.loaded; const at = h.since(['qa-reason'], Number(process.argv[3]), false)('qa-reason'); await h.settled(); console.log('pid ' + process.pid + ' asked at ' + process.argv[3] + ', hold began ' + at)`)
const T = 1798000000000; for (const now of [T, T + 86400000]) log(`RESULT module, a start at ${now}: ${run(`"${bun}" "${join(dir, 'hold.ts')}" "${ud}" ${now}`, 60000).out.trim().replace(/\s*\n\s*/g, ' | ')}; folder and file: ${run(`dir /b "${ud}" & type "${join(ud, 'wsl-move-phone-hold.json')}"`, 20000).out.trim().replace(/\s*\n\s*/g, ' | ')}`)
log('file rights ' + run(`icacls "${join(ud, 'wsl-move-phone-hold.json')}"`, 20000).out.trim())
const t = run('pnpm test src/main/ipc/wsl/wsl-move-relayed-phones.test.ts src/main/ipc/wsl/wsl-move-phone-hold-wiring.test.ts src/main/runtime/rpc/server/pairing --maxWorkers=2 --reporter=verbose', 1500000); log(`RESULT tests exit ${t.code}; "Saved a phone hold without restricting access" in the output: ${t.out.includes('Saved a phone hold without restricting')}\n` + t.out.slice(-60000)); process.exit(0)
