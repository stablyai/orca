// a second build next to the one under test: the released v1.4.322
import * as q from './lib.mjs'
const { log, sh, cmd } = q, D = 'D:\\a\\v322'
log(sh('git', ['-C', q.root, 'fetch', '-q', '--depth', '1', 'https://github.com/stablyai/orca', 'refs/tags/v1.4.322:refs/tags/v1.4.322'], 300000)); log(sh('git', ['-C', q.root, 'worktree', 'add', '--detach', D, 'v1.4.322'], 600000).slice(-200))
const at = (c, ms = 900000) => log(`${c}\n` + cmd(`cd /d ${D} && ${c}`, ms).slice(-700))
at('git rev-parse HEAD'); at('pnpm install --frozen-lockfile --ignore-scripts'); at('pnpm rebuild bun'); at('pnpm run --if-present build:packages'); at('node config/scripts/native-build/node-addons/ensure-native-runtime.mjs --runtime=electron'); at('pnpm run build:wsl-guest'); at('pnpm exec electron-vite build --mode e2e'); at('dir out\\main /b'); log(cmd(`if exist ${q.root}\\old-template xcopy /E /I /H /Q /Y ${q.root}\\old-template ${D}\\out\\orcad-template`, 300000)); at('dir out\\orcad-template /b'); process.exit(0)
