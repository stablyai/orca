// a second build next to the one under test: the released v1.4.322
import * as q from './lib.mjs'
import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
const { log, sh, cmd } = q, D = 'D:\\a\\v322', REF = globalThis.OLD_SHA // another commit instead of the release
log(sh('git', ['-C', q.root, 'fetch', '-q', '--depth', '1', 'https://github.com/stablyai/orca', REF ?? 'refs/tags/v1.4.322:refs/tags/v1.4.322'], 300000)); log(sh('git', ['-C', q.root, 'worktree', 'add', '--detach', D, REF ?? 'v1.4.322'], 600000).slice(-200))
const at = (c, ms = 900000) => log(`${c}\n` + cmd(`cd /d ${D} && ${c}`, ms).slice(-700))
at('git rev-parse HEAD'); at('pnpm install --frozen-lockfile --ignore-scripts'); at('pnpm rebuild bun'); at('pnpm run --if-present build:packages'); at('node config/scripts/native-build/node-addons/ensure-native-runtime.mjs --runtime=electron'); at('pnpm run build:wsl-guest'); at('pnpm exec electron-vite build --mode e2e'); at('dir out\\main /b'); if (existsSync(join(q.root, 'old-template'))) { log(cmd(`xcopy /E /I /H /Q /Y ${q.root}\\old-template ${D}\\out\\orcad-template`, 300000)); const n = existsSync(join(D, 'out/orcad-template')) ? readdirSync(join(D, 'out/orcad-template')) : []; log('SERVER FILES of v1.4.322: ' + n.join(' ')); if (!n.length) { log('SERVER FILES MISSING, the v1.4.322 build is not usable for WSL hosts'); process.exit(1) } } else { log('NO SERVER FILES given to this job: v1.4.322 cannot connect to WSL hosts here, only local cases count') }
process.exit(0)
