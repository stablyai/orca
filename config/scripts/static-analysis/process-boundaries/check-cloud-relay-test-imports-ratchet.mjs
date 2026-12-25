import { build } from 'esbuild'
import { globSync, readFileSync } from 'node:fs'
import { isBuiltin } from 'node:module'
import path from 'node:path'

// Cloud Verify installs only cloud dependencies. Desktop changes can affect its tests without triggering it.
const root = path.resolve(import.meta.dirname, '../../../..')
const relay = 'cloud/apps/relay-edge'
const manifest = JSON.parse(readFileSync(path.join(root, relay, 'package.json'), 'utf8'))
const packages = Object.keys({ ...manifest.dependencies, ...manifest.devDependencies })
const entryPoints = globSync(`${relay}/test/**/*.test.ts`, { cwd: root }).map((file) =>
  file.replaceAll('\\', '/')
)
if (!entryPoints.length) {
  throw new Error(`No relay tests under ${relay}/test. Check the Vitest include pattern.`)
}

await build({
  absWorkingDir: root,
  entryPoints,
  bundle: true,
  platform: 'node',
  format: 'esm',
  // Match relay-edge's Vitest config, which ignores the desktop tsconfig.
  tsconfigRaw: {},
  packages: 'external',
  write: false,
  outdir: 'relay-test-imports-in-memory',
  plugins: [
    {
      name: 'relay-test-imports',
      setup(builder) {
        // esbuild's input metafile also lists imports erased by TypeScript.
        builder.onResolve({ filter: /.*/ }, ({ importer, kind, path: request }) => {
          if (kind === 'dynamic-import') {
            return { external: true }
          }
          if (!importer || request.startsWith('.') || path.isAbsolute(request)) {
            return
          }
          const file = path.relative(root, importer).replaceAll('\\', '/')
          if (
            (file.startsWith('src/') || file.startsWith('mobile/src/')) &&
            !isBuiltin(request) &&
            !packages.some((name) => request === name || request.startsWith(`${name}/`))
          ) {
            console.error(
              `[cloud-relay-test-imports] ${file} imports ${request}, which ${relay} does not declare. Keep desktop-only dependencies out of the relay tests' static imports.`
            )
            process.exitCode = 1
          }
        })
      }
    }
  ]
})
