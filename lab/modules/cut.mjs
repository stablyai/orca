import { pathToFileURL } from 'node:url'
import { readFileSync } from 'node:fs'
import { relative } from 'node:path'
import { createRequire } from 'node:module'
const [root, out] = process.argv.slice(2)
const { build } = createRequire(root + '/package.json')('esbuild')
const m = await import(
  pathToFileURL(root + '/config/scripts/orcad-distribution/server-bundle/orcad-entry-build.mjs')
    .href
)
const eager = new Set(JSON.parse(readFileSync(out + '/log-b.60')).l.map((l) => l[0]))
let cut = 0
const plugin = {
  name: 'cut',
  setup(b) {
    b.onResolve({ filter: /.*/ }, async (a) => {
      if (a.kind !== 'dynamic-import' || a.pluginData === 1) return
      const r = await b.resolve(a.path, {
        kind: a.kind,
        importer: a.importer,
        resolveDir: a.resolveDir,
        pluginData: 1
      })
      if (r.external || r.errors.length) return r
      if (eager.has(relative(root, r.path))) return r
      cut++
      return { path: r.path, external: true }
    })
  }
}
const r = await build({
  ...m.ORCAD_COMMONJS_MODULE_OPTIONS,
  entryPoints: [root + '/' + m.ORCAD_ENTRY_POINT],
  bundle: true,
  platform: 'node',
  target: m.ORCAD_SERVER_BUILD_TARGET,
  format: 'cjs',
  outfile: `${out}/cut.js`,
  external: m.ORCAD_EXTERNAL_MODULES,
  plugins: [plugin, ...m.ORCAD_BUNDLE_PLUGINS],
  metafile: true,
  minify: true,
  legalComments: 'eof',
  absWorkingDir: root,
  define: { ...m.ORCAD_COMMONJS_MODULE_OPTIONS.define, 'process.env.NODE_ENV': '"production"' },
  logLevel: 'error'
})
console.log(
  'cut imports',
  cut,
  'inputs',
  Object.keys(Object.values(r.metafile.outputs)[0].inputs).length
)
