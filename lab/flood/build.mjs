/* oxlint-disable prefer-template -- throwaway measuring code, kept equal to the locally checked version */
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
const [W, name] = process.argv.slice(2)
const M = process.env.MODULES_TREE
const esbuild = createRequire(M + '/package.json')('esbuild')
const common = {
  bundle: true,
  platform: 'node',
  logLevel: 'error',
  nodePaths: [M + '/node_modules'],
  alias: { '@': W + '/src/renderer/src', '#shared': W + '/src/shared', '@w': W + '/src' },
  tsconfigRaw: '{}',
  jsx: 'automatic'
}
await esbuild.build({
  ...common,
  entryPoints: ['srv.ts'],
  outfile: `srv-${name}.mjs`,
  format: 'esm',
  define: { 'import.meta.env.MODE': '"production"' },
  external: ['electron', 'node-pty', 'bun:sqlite', 'jsonc-parser', '@parcel/watcher'],
  banner: {
    js: `import{createRequire as __cr}from'node:module';const require=__cr(${JSON.stringify(M + '/package.json')});var __dirname=import.meta.dirname,__filename=import.meta.filename;`
  }
})
await esbuild.build({
  ...common,
  entryPoints: ['app.ts'],
  outfile: `app-${name}.cjs`,
  format: 'cjs',
  define: {
    'import.meta.env': '{}',
    'import.meta.hot': 'undefined',
    'import.meta.url': '"file:///x"'
  },
  loader: Object.fromEntries(
    ['.css', '.svg', '.png', '.wav', '.mp3', '.woff2', '.wasm', '.ttf'].map((x) => [x, 'empty'])
  ),
  plugins: [
    {
      name: 'q',
      setup(b) {
        b.onResolve({ filter: /\?(url|raw|worker|inline)/ }, (a) => ({
          path: a.path,
          namespace: 'q'
        }))
        b.onLoad({ filter: /.*/, namespace: 'q' }, () => ({
          contents: 'export default ""',
          loader: 'js'
        }))
        b.onLoad({ filter: /terminal-fit\/pane-fit\.ts$/ }, (a) => ({
          loader: 'ts',
          resolveDir: a.path.replace(/\/[^/]*$/, ''),
          contents:
            readFileSync(a.path, 'utf8')
              .replace('export function safeFit(', 'function _a(')
              .replace('export function safeFitAndThen(', 'function _b(') +
            `\nexport function safeFit(){};export function safeFitAndThen(_p:any,_k:any,next:any){return {cancel(){},completion:new Promise<void>(r=>setTimeout(()=>{next();r()},3))}}`
        }))
      }
    }
  ]
})
