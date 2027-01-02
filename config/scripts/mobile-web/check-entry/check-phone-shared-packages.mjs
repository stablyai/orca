/** Release builds install only mobile/'s packages, so what src/shared imports must be pointed at mobile's copy. */
import { build } from 'esbuild'
import { globSync, readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { getTypeScript } from '../../tool-invocation/typescript-api.mjs'

const MOBILE = path.resolve(import.meta.dirname, '../../../../mobile')
const TSCONFIG = path.join(MOBILE, 'tsconfig.json')
// The app reaches about 1600 and the terminal document 80; fewer means the imports are not followed.
const MIN_SHARED_FILES = 50
// Metro's order for the phone app, without its style files.
const METRO_EXTENSIONS = ['.ts', '.tsx', '.mjs', '.js', '.jsx', '.json', '.cjs']
const ts = getTypeScript()

/** `paths` patterns that lead to a package in mobile/node_modules, not only to its types. */
function readTsconfigPackages() {
  const { config } = ts.readConfigFile(TSCONFIG, ts.sys.readFile)
  return Object.entries(config?.compilerOptions?.paths ?? {})
    .filter(([, [target]]) => /^\.\/node_modules\/(?!@types\/)/.test(target))
    .map(([pattern]) => pattern)
}

/** Packages in `singlePackageOwners`. Parsed, not run: loading the config writes files. */
function readMetroPackages() {
  const contents = readFileSync(path.join(MOBILE, 'metro.config.js'), 'utf8')
  const source = ts.createSourceFile('metro.config.js', contents, ts.ScriptTarget.Latest)
  const owners = source.statements
    .flatMap((statement) => statement.declarationList?.declarations ?? [])
    .find(({ name }) => name.text === 'singlePackageOwners')?.initializer
  const names = owners?.properties?.map(({ name }) => name) ?? []
  if (names.length === 0 || names.some((name) => typeof name?.text !== 'string')) {
    throw new Error('Cannot read the keys of `singlePackageOwners` in mobile/metro.config.js.')
  }
  return names.flatMap(({ text }) => [text, `${text}/*`])
}

/** Packages that files outside mobile/ import in one phone bundle, each with its importers. */
async function collectSharedPackages(entryPoints, resolveExtensions) {
  const packages = new Map()
  const recordPackages = {
    name: 'record-packages',
    setup(phoneBuild) {
      phoneBuild.onResolve({ filter: /^[^./]/ }, ({ path: specifier, importer, kind }) => {
        if (kind === 'entry-point' || /^(?:@|#shared)\//.test(specifier)) {
          return undefined
        }
        const file = path.relative(MOBILE, importer).split(path.sep).join('/')
        if (file.startsWith('../')) {
          packages.set(specifier, [...(packages.get(specifier) ?? []), file.slice(3)])
        }
        return { path: specifier, external: true }
      })
      phoneBuild.onLoad({ filter: /.*/ }, ({ path: file }) =>
        /\.(?:[cm]?[jt]sx?|json)$/.test(file) ? undefined : { contents: '', loader: 'empty' }
      )
    }
  }
  const { metafile } = await build({
    absWorkingDir: MOBILE,
    entryPoints,
    tsconfig: TSCONFIG,
    resolveExtensions,
    platform: 'neutral',
    bundle: true,
    metafile: true,
    write: false,
    outdir: 'unused',
    plugins: [recordPackages]
  })
  const sharedFiles = Object.keys(metafile.inputs).filter((file) => file.startsWith('../')).length
  if (sharedFiles < MIN_SHARED_FILES) {
    throw new Error(`Followed ${entryPoints[0]} into only ${sharedFiles} files outside mobile/.`)
  }
  return packages
}

const covered = [...readTsconfigPackages(), ...readMetroPackages()]
const isCovered = (specifier) =>
  covered.some((pattern) =>
    pattern.endsWith('*') ? specifier.startsWith(pattern.slice(0, -1)) : specifier === pattern
  )
const { dependencies } = JSON.parse(readFileSync(path.join(MOBILE, 'package.json'), 'utf8'))
const isInstalled = (specifier) =>
  Object.hasOwn(dependencies, /^(?:@[^/]+\/)?[^/]+/.exec(specifier)[0])
const problems = new Set()

// The phone's route list (mobile/scripts/expo-router-ctx.*.js) leaves the web pages out.
const routes = globSync('app/**/*.{ts,tsx}', { cwd: MOBILE, exclude: ['**/*.web.*'] })
if (routes.length === 0) {
  throw new Error('Found no screens in mobile/app.')
}
for (const platform of ['ios', 'android']) {
  const extensions = METRO_EXTENSIONS.flatMap((extension) =>
    [`.${platform}`, '.native', ''].map((suffix) => suffix + extension)
  )
  const packages = await collectSharedPackages(['index.js', ...routes], extensions)
  for (const [specifier, files] of packages) {
    const places = [
      !isCovered(specifier) && '`singlePackageOwners` in mobile/metro.config.js',
      !isInstalled(specifier) && '`dependencies` in mobile/package.json'
    ].filter(Boolean)
    if (places.length > 0) {
      problems.add(
        `${files.join(', ')} imports \`${specifier}\`, but phone release builds only have mobile's packages. Add it to ${places.join(' and ')}.`
      )
    }
  }
}

// mobile's postinstall bundles the terminal document, without either list.
const documentPackages = await collectSharedPackages(
  ['src/terminal/document/native-document-entry.ts'],
  ['.tsx', '.ts', '.js', '.json']
)
for (const [specifier, files] of documentPackages) {
  problems.add(
    `${files.join(', ')} imports \`${specifier}\`, but mobile/scripts/build-terminal-document-script.mjs finds no packages for code outside mobile/. Move the import to a file that the terminal document does not use.`
  )
}

if (problems.size > 0) {
  console.error([...problems].join('\n'))
  process.exit(1)
}
console.log('The phone takes every package that code outside mobile/ imports from mobile.')
