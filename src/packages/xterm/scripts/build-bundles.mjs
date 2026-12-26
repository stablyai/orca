import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, relative, sep } from 'node:path'
import { Worker } from 'node:worker_threads'
import { runProcess } from '@orca/process-host'
import { build as esbuild } from 'esbuild'
import { VARIANTS } from './xterm-bundles.mjs'

const PACKAGE_DIR = dirname(import.meta.dirname)
const PROCESS_TIMEOUT_MS = 120_000

const LICENSE_BANNER = `/**
 * Copyright (c) 2014-2024 The xterm.js authors. All rights reserved.
 * @license MIT
 *
 * Copyright (c) 2012-2013, Christopher Jeffrey (MIT License)
 * @license MIT
 *
 * Originally forked from (with the author's permission):
 *   Fabrice Bellard's javascript vt100 for jslinux:
 *   http://bellard.org/jslinux/
 *   Copyright (c) 2011 Fabrice Bellard
 */
/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/`

async function run(program, args, options) {
  const result = await runProcess({ program, args, timeoutMs: PROCESS_TIMEOUT_MS, ...options })
  if (result.code !== 0) {
    const reason = result.timedOut ? 'timed out' : (result.signal ?? result.code)
    throw new Error(`xterm build step failed (${reason}):\n${result.stdout}${result.stderr}`)
  }
}

/** `git apply` skips every hunk in silence when it finds a repository above the working directory. */
async function applyPatch(directory, patchPath) {
  // Windows git otherwise rewrites patched files with CRLF.
  const args = ['-c', 'core.autocrlf=false', '-c', 'core.eol=lf', 'apply', '--whitespace=nowarn']
  await run('git', [...args, patchPath], {
    cwd: directory,
    env: { ...process.env, GIT_DIR: join(directory, '.no-repository') }
  })
}

/** Copies the source without tests, so they are neither compiled nor type-checked. */
function copySource(sourceRoot, target) {
  for (const directory of ['src', 'typings', 'addons']) {
    cpSync(join(sourceRoot, directory), join(target, directory), {
      recursive: true,
      filter: (path) =>
        !path.endsWith('.test.ts') &&
        !relative(sourceRoot, path)
          .split(sep)
          .some((part) => ['node_modules', 'lib', 'out', 'test'].includes(part))
    })
  }
}

function packageDirectory(name, from = PACKAGE_DIR) {
  // Not `resolve()`: some of these packages do not export their package.json.
  const directory = createRequire(join(realpathSync(from), 'package.json'))
    .resolve.paths(name)
    .map((modules) => join(modules, name))
    .find((candidate) => existsSync(candidate))
  if (!directory) {
    throw new Error(`${name} is not installed. Run pnpm install.`)
  }
  return realpathSync(directory)
}

/** Real copies: bundle bytes include these paths, and pnpm's real paths differ per machine. */
function installBundledDependencies(stage, fastPath) {
  const wasmParts = packageDirectory('xterm-wasm-parts')
  const directories = {
    sixel: packageDirectory('sixel'),
    'xterm-wasm-parts': wasmParts,
    'inwasm-runtime': packageDirectory('inwasm-runtime', wasmParts),
    'lru-cache': packageDirectory('lru-cache'),
    'opentype.js': packageDirectory('opentype.js'),
    '@types/opentype.js': packageDirectory('@types/opentype.js')
  }
  for (const [name, directory] of Object.entries(directories)) {
    cpSync(directory, join(stage, 'node_modules', name), {
      recursive: true,
      dereference: true,
      filter: (path) => path === directory || !path.slice(directory.length).includes('node_modules')
    })
  }
  const loader = join(stage, 'node_modules/source-map-loader')
  mkdirSync(join(loader, 'dist'), { recursive: true })
  writeFileSync(join(loader, 'package.json'), '{"main":"dist/cjs.js"}\n')
  // Webpack keeps a CommonJS `require` even when every use of it was compiled out.
  const dropFastPath =
    'source.replace(/^const \\w+ = require\\("[./]+\\/fast\\/\\w+"\\);$/gm, \'\')'
  writeFileSync(
    join(loader, 'dist/cjs.js'),
    `module.exports = (source) => ${fastPath ? 'source' : dropFastPath}\n`
  )
}

function stampVersion(stage, version) {
  const path = join(stage, 'src/common/Version.ts')
  const source = readFileSync(path, 'utf8')
  const stamped = source.replace(
    /export const XTERM_VERSION = '[^']+';/,
    `export const XTERM_VERSION = '${version}';`
  )
  if (!stamped.includes(`'${version}'`)) {
    throw new Error('src/common/Version.ts no longer declares XTERM_VERSION')
  }
  writeFileSync(path, stamped)
}

async function compile(stage, { target, emit, keepComments = false }, index) {
  const project = join(stage, `tsconfig.build-${index}.json`)
  const outDir = `.emit-${index}`
  writeFileSync(
    project,
    JSON.stringify({
      compilerOptions: {
        target,
        module: 'commonjs',
        moduleResolution: 'bundler',
        lib: ['dom', 'es2021'],
        types: [],
        rootDir: '.',
        outDir,
        paths: {
          'common/*': ['./src/common/*'],
          'browser/*': ['./src/browser/*'],
          ...Object.fromEntries(
            readdirSync(join(stage, 'addons')).map((addon) => [
              `@xterm/${addon}`,
              [`./addons/${addon}/typings/${addon}.d.ts`]
            ])
          )
        },
        strict: true,
        skipLibCheck: true,
        removeComments: !keepComments,
        experimentalDecorators: true,
        noEmitOnError: true
      },
      include: [...emit.map((directory) => `${directory}/**/*`), 'typings/*.d.ts']
    })
  )
  const compiler = join(packageDirectory('typescript'), 'bin/tsc')
  await run(process.execPath, [compiler, '-p', project], { cwd: stage })
  for (const directory of emit) {
    // Upstream compiles `src/x` to `out/x`, and an addon's `src` to its own `out`.
    const compiled = directory.startsWith('src/')
      ? join('out', directory.slice('src/'.length))
      : join(dirname(directory), 'out')
    mkdirSync(dirname(join(stage, compiled)), { recursive: true })
    renameSync(join(stage, outDir, directory), join(stage, compiled))
  }
}

function bundleCommonJs(stage, bundle, define) {
  return new Promise((resolveBundle, reject) => {
    const worker = new Worker(new URL('./bundle-worker.mjs', import.meta.url), {
      workerData: { stage, bundle, define }
    })
    worker.once('error', reject)
    worker.once('message', ({ error }) => {
      void worker.terminate()
      if (error) {
        reject(new Error(`xterm ${bundle.output}.js:\n${error}`))
      } else {
        resolveBundle()
      }
    })
  })
}

/** Even unused code changes the names esbuild picks, so desktop and the addons see only what `fast/` exports. */
const hideFastPath = {
  name: 'xterm-hide-fast-path',
  setup(build) {
    build.onLoad({ filter: /[\\/]src[\\/]common[\\/]fast[\\/]/ }, ({ path }) => ({
      contents: readFileSync(path, 'utf8')
        .match(/^export (?:function|let|class) \w+/gm)
        .map((declaration) => `export let ${declaration.split(' ')[2]};`)
        .join('\n')
    }))
  }
}

async function bundleModule(stage, { source, output, platform }, define) {
  const { metafile } = await esbuild({
    absWorkingDir: stage,
    metafile: true,
    entryPoints: [source],
    outfile: `${output}.mjs`,
    ...(platform ? { platform } : {}),
    bundle: true,
    format: 'esm',
    target: 'es2021',
    treeShaking: true,
    minify: true,
    legalComments: 'none',
    logLevel: 'warning',
    define,
    plugins: define.__HEADLESS_FAST_PATH__ === 'true' ? [] : [hideFastPath],
    banner: { js: LICENSE_BANNER }
  })
  const [{ inputs }] = Object.values(metafile.outputs)
  return Object.keys(inputs).filter((path) => inputs[path].bytesInOutput > 0)
}

async function buildVariant(variant, { sourceRoot, stage, usePatches, version }) {
  rmSync(stage, { recursive: true, force: true })
  copySource(sourceRoot, stage)
  if (usePatches && variant.patch) {
    await applyPatch(stage, join(PACKAGE_DIR, 'variants', variant.patch))
  }
  if (variant.stampVersion) {
    stampVersion(stage, version)
  }
  installBundledDependencies(stage, variant.fastPath)
  const define = { __HEADLESS_FAST_PATH__: String(variant.fastPath === true) }
  const [moduleInputs] = await Promise.all([
    Promise.all(variant.bundles.map((bundle) => bundleModule(stage, bundle, define))),
    Promise.all(variant.compile.map((unit, index) => compile(stage, unit, index))).then(() =>
      Promise.all(variant.bundles.map((bundle) => bundleCommonJs(stage, bundle, define)))
    )
  ])
  if (!variant.fastPath) {
    variant.bundles.forEach(({ output }, index) =>
      checkNoFastPath(stage, output, moduleInputs[index])
    )
  }
}

/** A fast-path use outside a `__HEADLESS_FAST_PATH__` branch would crash in the browser. */
function checkNoFastPath(stage, output, moduleInputs) {
  const commonJs = readFileSync(join(stage, `${output}.js`), 'utf8')
  if (
    moduleInputs.some((file) => file.startsWith('src/common/fast/')) ||
    /\b(FastPath|LineCells|GroundRun)_1\b/.test(commonJs)
  ) {
    throw new Error(`${output} uses src/common/fast outside a __HEADLESS_FAST_PATH__ branch`)
  }
}

/** Builds every bundle; returns the directory each variant was staged in. */
export async function buildBundles({ sourceRoot, stagingRoot, usePatches, version }) {
  const stages = {}
  await Promise.all(
    VARIANTS.map((variant) => {
      stages[variant.name] = join(stagingRoot, variant.name)
      return buildVariant(variant, {
        sourceRoot,
        stage: stages[variant.name],
        usePatches,
        version
      })
    })
  )
  return stages
}
