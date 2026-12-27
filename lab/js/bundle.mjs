// SCRATCH: the server's own JavaScript, readable, by both bundlers. node bundle.mjs <out dir>
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { build } from 'esbuild'
import {
  ORCAD_BUNDLE_PLUGINS,
  ORCAD_COMMONJS_MODULE_OPTIONS,
  ORCAD_EXTERNAL_MODULES,
  ORCAD_PRODUCTION_DEFINES,
  ORCAD_SERVER_BUILD_TARGET
} from '../../config/scripts/orcad-distribution/server-bundle/orcad-entry-build.mjs'
import { BUN_AOT_TYPED_SOURCE_ARGS } from '../../config/scripts/desktop-build/bun-aot-typed-source.mjs'
const out = process.argv[2]
await build({
  ...ORCAD_COMMONJS_MODULE_OPTIONS,
  entryPoints: ['src/main/orcad/main.ts'],
  bundle: true,
  platform: 'node',
  target: ORCAD_SERVER_BUILD_TARGET,
  format: 'cjs',
  outfile: join(out, 'node', 'node.js'),
  external: ORCAD_EXTERNAL_MODULES,
  plugins: ORCAD_BUNDLE_PLUGINS,
  define: {
    ...ORCAD_COMMONJS_MODULE_OPTIONS.define,
    'process.env.NODE_ENV': '"production"'
  },
  logLevel: 'error'
})
const defines = {
  ...ORCAD_PRODUCTION_DEFINES,
  __ORCA_CLI_VERSION__: '"0"',
  __ORCA_BUN_AOT__: 'true'
}
execFileSync(
  'bun',
  [
    'build',
    'config/scripts/orcad-distribution/server-bundle/orcad-bun-entry.ts',
    '--target=bun',
    '--outdir',
    join(out, 'bun'),
    ...Object.entries(defines).flatMap(([k, v]) => ['--define', `${k}=${v}`]),
    ...BUN_AOT_TYPED_SOURCE_ARGS,
    ...[...ORCAD_EXTERNAL_MODULES, 'cpu-features'].flatMap((m) => ['--external', m])
  ],
  { stdio: 'inherit' }
)
