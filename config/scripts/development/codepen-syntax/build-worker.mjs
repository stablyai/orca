import { build } from 'esbuild'
import { createRequire } from 'node:module'
import { copyFile, mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const [checkout, vscode, ...installedProviders] = process.argv.slice(2)
if (!checkout || !vscode) {
  throw new Error(
    'Usage: node build-worker.mjs <built CodePen checkout> <VS Code app resources/app> [installed provider directories...]'
  )
}

const codepen = path.resolve(checkout)
const code = path.resolve(vscode)
const orca = fileURLToPath(new URL('../../../../', import.meta.url))
const output = path.join(orca, 'src/renderer/src/components/editor/codepen-syntax', 'generated')
const assets = path.join(output, 'assets')
const runtime = path.join(codepen, 'runtime')
const require = createRequire(path.join(codepen, 'package.json'))
const json = async (file) => JSON.parse(await readFile(file, 'utf8'))
const { ensureProvider } = await import(
  pathToFileURL(path.join(codepen, 'scripts/lib/providers.mjs')).href
)
const { textmateTheme } = await import(
  pathToFileURL(path.join(codepen, 'scripts/lib/token-colors.mjs')).href
)
const { version } = await json(path.join(code, 'package.json'))
const contract = await json(path.join(codepen, 'compatibility/scopes.json'))
process.env.CODEPEN_PROVIDER_CACHE ??= path.join(codepen, '.cache/codepen-theme/providers')
const installed = new Map()
for (const directory of installedProviders) {
  const {
    publisher,
    name,
    version: providerVersion
  } = await json(path.join(directory, 'package.json'))
  const id = `${publisher}.${name}`
  installed.set(id.toLowerCase(), path.resolve(directory))
  console.log(`Using local grammar provider ${id}@${providerVersion}`)
}
const providers = []
for (const provider of contract.providers.filter(({ kind }) => kind === 'recommended')) {
  providers.push(
    installed.get(provider.id.toLowerCase()) ??
      (await ensureProvider(provider, version)).extensionRoot
  )
}
const roots = new Map(contract.cases.map(({ languageId, rootScope }) => [languageId, rootScope]))
const grammars = new Map()
const injections = new Map()
const files = new Map()
const extensions = new Map()

async function register(root, preferred) {
  let manifest
  try {
    manifest = await json(path.join(root, 'package.json'))
  } catch (error) {
    if (error.code === 'ENOENT') {
      return
    }
    throw error
  }
  for (const grammar of manifest.contributes?.grammars ?? []) {
    if (preferred || !grammars.has(grammar.scopeName)) {
      grammars.set(grammar.scopeName, path.resolve(root, grammar.path))
    }
    for (const scope of grammar.injectTo ?? []) {
      injections.set(scope, [...(injections.get(scope) ?? []), grammar.scopeName])
    }
  }
  for (const language of manifest.contributes?.languages ?? []) {
    if (!roots.has(language.id)) {
      continue
    }
    for (const file of language.filenames ?? []) {
      if (preferred || !files.has(file.toLowerCase())) {
        files.set(file.toLowerCase(), language.id)
      }
    }
    for (const extension of language.extensions ?? []) {
      if (preferred || !extensions.has(extension.toLowerCase())) {
        extensions.set(extension.toLowerCase(), language.id)
      }
    }
  }
}

const builtin = path.join(code, 'extensions')
for (const entry of (await readdir(builtin, { withFileTypes: true })).sort((a, b) =>
  a.name.localeCompare(b.name)
)) {
  if (entry.isDirectory() && entry.name !== 'node_modules') {
    await register(path.join(builtin, entry.name), false)
  }
}
for (const provider of providers) {
  await register(provider, true)
}

await mkdir(assets, { recursive: true })
const reachable = new Map()
function grammarReferences(value, refs) {
  if (!value || typeof value !== 'object') {
    return
  }
  for (const [key, element] of Object.entries(value)) {
    if (key === 'include' && typeof element === 'string') {
      const scope = element.split('#', 1)[0]
      if (scope && !scope.startsWith('$')) {
        refs.add(scope)
      }
    } else {
      grammarReferences(element, refs)
    }
  }
}
async function addGrammar(scope) {
  const file = grammars.get(scope)
  if (!file || reachable.has(scope)) {
    return
  }
  const name = `textmate-${reachable.size}.json`
  reachable.set(scope, name)
  const grammar = require('vscode-textmate').parseRawGrammar(await readFile(file, 'utf8'), file)
  await writeFile(path.join(assets, name), JSON.stringify(grammar))
  const refs = new Set(injections.get(scope))
  grammarReferences(grammar, refs)
  for (const dependency of refs) {
    await addGrammar(dependency)
  }
}
for (const root of roots.values()) {
  if (!grammars.has(root)) {
    throw new Error(`Required VS Code grammar is missing: ${root}`)
  }
  await addGrammar(root)
}
const wasm = await readdir(path.join(runtime, 'grammars'))
for (const file of wasm) {
  await copyFile(path.join(runtime, 'grammars', file), path.join(assets, file))
}
await copyFile(
  path.join(runtime, 'vendor/web-tree-sitter.wasm'),
  path.join(assets, 'web-tree-sitter.wasm')
)
await copyFile(
  require.resolve('vscode-oniguruma/release/onig.wasm'),
  path.join(assets, 'onig.wasm')
)

const original = await json(path.join(codepen, 'themes/codepen-theme.json'))
const italics = await json(path.join(codepen, 'themes/codepen-theme-italics.json'))
const palette = await json(path.join(runtime, 'palette.json'))
const themes = { original: textmateTheme(original), italics: textmateTheme(italics) }
const { maximumDocumentLength } = require(path.join(runtime, 'refine.js'))
const config = {
  maximumDocumentLength,
  files: Object.fromEntries(files),
  suffixes: [...extensions].sort(([a], [b]) => b.length - a.length),
  languages: [...roots.keys()]
}
await writeFile(path.join(output, 'languages.json'), JSON.stringify(config))

const assetUrl = (file) => `new URL(${JSON.stringify(`./assets/${file}`)}, import.meta.url).href`
const assetsModule = `
  export const grammarUrls = {${[...reachable].map(([scope, file]) => `${JSON.stringify(scope)}:${assetUrl(file)}`).join(',')}}
  export const wasmUrls = {${wasm.map((file) => `${JSON.stringify(file)}:${assetUrl(file)}`).join(',')}}
  export const parserUrl = ${assetUrl('web-tree-sitter.wasm')}
  export const onigUrl = ${assetUrl('onig.wasm')}
  export const roots = ${JSON.stringify(Object.fromEntries(roots))}
  export const injections = ${JSON.stringify(Object.fromEntries(injections))}
  export const themes = ${JSON.stringify(themes)}
  export const palette = ${JSON.stringify(palette)}
`
await build({
  entryPoints: [fileURLToPath(new URL('./worker-entry.mjs', import.meta.url))],
  bundle: true,
  format: 'esm',
  platform: 'browser',
  target: 'es2022',
  minify: true,
  outfile: path.join(output, 'worker.mjs'),
  define: { __dirname: '""' },
  external: ['fs/promises', 'module', 'perf_hooks', 'fs', 'path', 'os', 'crypto', 'inspector'],
  plugins: [
    {
      name: 'codepen-browser-adapter',
      setup(builder) {
        builder.onResolve({ filter: /^(vscode-textmate|vscode-oniguruma)$/ }, ({ path: name }) => ({
          path: require.resolve(name)
        }))
        builder.onResolve(
          { filter: /^(codepen-(?:assets|refine)|node:path|\.\/vendor\/web-tree-sitter\.cjs)$/ },
          ({ path: name }) =>
            name === 'codepen-refine'
              ? { path: path.join(runtime, 'refine.js') }
              : { path: name, namespace: 'codepen-browser' }
        )
        builder.onLoad({ filter: /.*/, namespace: 'codepen-browser' }, ({ path: name }) => {
          if (name === 'codepen-assets') {
            return { contents: assetsModule }
          }
          if (name === 'node:path') {
            return { contents: 'exports.join = (...parts) => parts.filter(Boolean).join("/")' }
          }
          return {
            resolveDir: codepen,
            contents: `
          import { Parser as WasmParser, Language as WasmLanguage } from 'web-tree-sitter'
          import { parserUrl, wasmUrls } from 'codepen-assets'
          export class Parser extends WasmParser {
            static async init() {
              const response = await fetch(parserUrl)
              if (!response.ok) throw new Error('Cannot load CodePen Tree-sitter runtime')
              return WasmParser.init({ wasmBinary: await response.arrayBuffer() })
            }
          }
          export const Language = {
            load: (file) => WasmLanguage.load(wasmUrls[file.split('/').pop()])
          }
        `
          }
        })
      }
    }
  ]
})

const foregrounds = new Set(Object.values(palette))
for (const theme of Object.values(themes)) {
  for (const entry of theme.settings) {
    foregrounds.add(entry.settings.foreground)
  }
}
const css = [...foregrounds]
  .filter((color) => /^#[0-9a-f]{6}(?:[0-9a-f]{2})?$/i.test(color))
  .map(
    (color) =>
      `.monaco-editor .codepen-color-${color.slice(1).toLowerCase()} { color: ${color} !important; }`
  )
for (let font = 0; font < 16; font++) {
  css.push(
    `.monaco-editor .codepen-font-${font} { font-style: ${font & 1 ? 'italic' : 'normal'} !important; font-weight: ${font & 2 ? 'bold' : 'normal'} !important;${font & 12 ? ` text-decoration: ${[font & 4 && 'underline', font & 8 && 'line-through'].filter(Boolean).join(' ')};` : ''} }`
  )
}
await writeFile(path.join(output, 'colors.css'), `${css.join('\n')}\n`)
await writeFile(
  path.join(output, 'bundle.ts'),
  `import languages from './languages.json'
import './colors.css'

export default {
  languages,
  createWorker: () => new Worker(new URL('./worker.mjs', import.meta.url), { type: 'module' })
}
`
)
console.log(
  `Prepared ${roots.size} languages, ${reachable.size} TextMate grammars and ${wasm.length} CodePen parsers (VS Code ${version})`
)
