// node build.mjs <repo root> <out file>; uses the repo's own esbuild
import { createRequire } from 'node:module'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
const [repo, outfile] = process.argv.slice(2)
const esbuild = createRequire(join(repo, 'package.json'))('esbuild')
await esbuild.build({
  entryPoints: [join(dirname(fileURLToPath(import.meta.url)), 'idle-server.ts')],
  outfile, bundle: true, platform: 'node', format: 'cjs', target: 'node24', external: ['electron'],
  alias: { '@repo': repo }, tsconfig: join(repo, 'config/tsconfig.node.json'), nodePaths: [join(repo, 'node_modules')], logLevel: 'error'
})
