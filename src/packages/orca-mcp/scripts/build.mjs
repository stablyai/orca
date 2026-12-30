import { chmodSync, mkdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { build } from 'esbuild'

const packageRoot = resolve(import.meta.dirname, '..')
const sharedRoot = resolve(packageRoot, '../../shared')
const outFile = resolve(packageRoot, 'dist/cli.mjs')

mkdirSync(dirname(outFile), { recursive: true })

await build({
  entryPoints: [resolve(packageRoot, 'src/cli.ts')],
  outfile: outFile,
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node18',
  banner: {
    js: [
      '#!/usr/bin/env node',
      "import { fileURLToPath as __orcaFileUrlToPath } from 'node:url';",
      "import { dirname as __orcaDirname } from 'node:path';",
      'const __filename = __orcaFileUrlToPath(import.meta.url);',
      'const __dirname = __orcaDirname(__filename);'
    ].join('\n')
  },
  external: ['@modelcontextprotocol/sdk', '@modelcontextprotocol/sdk/*', 'ws', 'tweetnacl', 'zod'],
  plugins: [
    {
      name: 'resolve-orca-shared-alias',
      setup(pluginBuild) {
        pluginBuild.onResolve({ filter: /^#shared\// }, (args) => {
          const subpath = args.path.slice('#shared/'.length)
          return { path: resolve(sharedRoot, `${subpath}.ts`) }
        })
      }
    }
  ]
})

chmodSync(outFile, 0o755)
console.log(`Built ${outFile}`)
