// node build.mjs <orca clone> <out dir>: an Electron main process with Orca's own list code and process worker
import { createRequire } from 'node:module'
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
const R = resolve(process.argv[2]), D = resolve(process.argv[3]), H = import.meta.dirname, { build } = createRequire(join(R, 'package.json'))('esbuild')
mkdirSync(D, { recursive: true })
const own = { name: 'own', setup(b) { b.onResolve({ filter: /^@repo\// }, (a) => ({ path: join(R, a.path.slice(6) + '.ts') })) } }
const common = { bundle: true, conditions: ['orca-source'], platform: 'node', format: 'cjs', absWorkingDir: R, tsconfig: join(R, 'tsconfig.json'), external: ['electron', '*.node', '@orca/windows-registry', '@orca/windows-notifications', '@orca/windows-power', '@orca/windows-security'], logLevel: 'error', define: { 'import.meta.url': '__u' }, plugins: [own], banner: { js: "require('./slow.cjs');const __u=require('url').pathToFileURL(__filename).href;" } }
await build({ ...common, entryPoints: [join(H, 'driver.ts')], outfile: join(D, 'driver.cjs') })
await build({ ...common, entryPoints: [join(R, 'src/main/worker-thread-child-process/worker-thread-child-process-entry.ts')], outfile: join(D, 'worker-thread-child-process-entry.js') })
copyFileSync(join(H, 'slow.cjs'), join(D, 'slow.cjs')); writeFileSync(join(D, 'package.json'), '{"name":"qa-list","main":"driver.cjs"}')
