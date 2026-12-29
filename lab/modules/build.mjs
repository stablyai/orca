import { pathToFileURL } from 'node:url'
import { writeFileSync } from 'node:fs'
const [root, out] = process.argv.slice(2)
const { createRequire } = await import('node:module')
const { build } = createRequire(root + '/package.json')('esbuild')
const m = await import(
  pathToFileURL(root + '/config/scripts/orcad-distribution/server-bundle/orcad-entry-build.mjs')
    .href
)
for (const minify of [true, false]) {
  const r = await build({
    ...m.ORCAD_COMMONJS_MODULE_OPTIONS,
    entryPoints: [root + '/' + m.ORCAD_ENTRY_POINT],
    bundle: true,
    platform: 'node',
    target: m.ORCAD_SERVER_BUILD_TARGET,
    format: 'cjs',
    outfile: `${out}/${minify ? 'min' : 'plain'}.js`,
    external: m.ORCAD_EXTERNAL_MODULES,
    plugins: m.ORCAD_BUNDLE_PLUGINS,
    metafile: true,
    minify,
    legalComments: 'eof',
    absWorkingDir: root,
    define: { ...m.ORCAD_COMMONJS_MODULE_OPTIONS.define, 'process.env.NODE_ENV': '"production"' },
    logLevel: 'error'
  })
  writeFileSync(`${out}/${minify ? 'min' : 'plain'}.meta.json`, JSON.stringify(r.metafile))
}
