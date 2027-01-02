const [, , W, out] = process.argv,
  es = require('node:module').createRequire(`${W}/package.json`)('esbuild'),
  fs = require('node:fs')
const common = {
  bundle: true,
  platform: 'node',
  tsconfig: `${W}/config/tsconfig.node.json`,
  nodePaths: [`${W}/node_modules`],
  external: ['electron', 'node-pty', '*.node'],
  logLevel: 'error',
  plugins: [
    {
      name: 'w',
      setup(b) {
        b.onResolve({ filter: /^@W\// }, (a) =>
          b.resolve(W + a.path.slice(2), { resolveDir: W, kind: a.kind })
        )
      }
    }
  ]
}
const banner = {
  js: "import{createRequire as __cr}from'node:module';const require=__cr(import.meta.url);const __dirname=import.meta.dirname,__filename=import.meta.filename;"
}
Promise.all([
  es.build({
    ...common,
    entryPoints: [require('node:path').join(__dirname, 'session.ts')],
    format: 'esm',
    outfile: `${out}/session.mjs`,
    banner
  }),
  es.build({
    ...common,
    entryPoints: [`${W}/src/main/daemon/daemon-entry.ts`],
    format: 'cjs',
    outfile: `${out}/app/daemon-entry.js`
  })
])
  .then(() => {
    const f = `${out}/app/daemon-entry.js`
    fs.writeFileSync(f, require('./points.cjs')(fs.readFileSync(f, 'utf8')))
    console.log('built')
  })
  .catch((e) => {
    console.error(e)
    process.exit(1)
  })
