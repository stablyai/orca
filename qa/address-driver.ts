// the app's own runWslGuestNodeHelper on plain Node: driver.mjs <checkout> <data folder> <helper file> <label> <distro> <home>; every line on stdin is one check
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { runWslGuestNodeHelper } from 'QA_ROOT/src/main/wsl/execution/wsl-guest-node-helper'
import { setAppEnvironment } from 'QA_ROOT/src/shared/app-lifecycle/app-environment'
const [, , root, data, helperFilename, helperLabel, distro, home] = process.argv
setAppEnvironment({ getPath: (n) => (n === 'userData' ? data : join(data, n)), getAppPath: () => root, getVersion: () => '0.0.0', isPackaged: () => false, onWillQuit: () => {}, exit: (c) => process.exit(c), getAppMetrics: () => [] })
for await (const line of createInterface({ input: process.stdin })) {
  if (!line.trim()) continue
  const at = Date.now()
  const r = await runWslGuestNodeHelper({ distro, helperFilename, helperLabel, helperArgs: [home, distro, 'check:address', 'a1'], input: '{}', timeoutMs: 15000 }).then((answer) => ({ answer, exit: 0 }), (e) => ({ error: String(e?.message ?? e).slice(0, 400), exit: e?.code ?? null }))
  console.log('ANSWER ' + JSON.stringify({ at, ms: Date.now() - at, ...r }))
}
process.exit(0)
