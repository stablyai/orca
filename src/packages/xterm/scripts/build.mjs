import { randomUUID } from 'node:crypto'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import { lock } from '../../../shared/filesystem/file-lock.ts'
import {
  hashPackageInputs,
  PACKAGES
} from '../../../../config/scripts/workspace-package-build/build-workspace-packages.mjs'
import { buildBundles } from './build-bundles.mjs'
import { restoreSharedOutput, saveSharedOutput } from './shared-output-cache.mjs'
import { writeTypedSource } from './typed-source.mjs'
import { BUNDLE_FILES, OUTPUT_DIRECTORIES } from './xterm-bundles.mjs'

const PACKAGE_DIR = dirname(import.meta.dirname)
const RETRYABLE_RENAME_CODES = new Set(['EPERM', 'EACCES', 'EBUSY'])

function listFiles(directory, base = directory) {
  if (!existsSync(directory)) {
    return []
  }
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name)
    return entry.isDirectory() ? listFiles(path, base) : [relative(base, path)]
  })
}

async function renameReplacing(source, target) {
  // Windows reports a transient sharing violation while a scanner or loader has the target open.
  for (let attempt = 0; ; attempt += 1) {
    try {
      renameSync(source, target)
      return
    } catch (error) {
      const retry = process.platform === 'win32' && RETRYABLE_RENAME_CODES.has(error.code)
      if (!retry || attempt >= 20) {
        throw error
      }
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
  }
}

/** Unchanged files stay untouched, so a rebuild never disturbs a running app or dev server. */
async function publish(builtDir, targetDir) {
  const built = new Set(listFiles(builtDir))
  for (const file of built) {
    const target = join(targetDir, file)
    if (existsSync(target) && readFileSync(join(builtDir, file)).equals(readFileSync(target))) {
      continue
    }
    mkdirSync(dirname(target), { recursive: true })
    // The staging directory can be on another filesystem, where rename fails.
    const temporary = `${target}.${randomUUID().slice(0, 8)}`
    copyFileSync(join(builtDir, file), temporary)
    await renameReplacing(temporary, target)
  }
  for (const file of listFiles(targetDir)) {
    if (!built.has(file)) {
      rmSync(join(targetDir, file), { force: true })
    }
  }
}

async function buildInto(outputRoot, stagingRoot) {
  const { version } = JSON.parse(readFileSync(join(PACKAGE_DIR, 'package.json'), 'utf8'))
  const stages = await buildBundles({
    sourceRoot: PACKAGE_DIR,
    stagingRoot,
    version
  })
  const copy = (source, file) => {
    const target = join(outputRoot, file)
    mkdirSync(dirname(target), { recursive: true })
    copyFileSync(source, target)
  }
  for (const file of BUNDLE_FILES) {
    const stage = Object.values(stages).find((directory) => existsSync(join(directory, file)))
    copy(join(stage, file), file)
  }
  copy(join(PACKAGE_DIR, 'typings/xterm-headless.d.ts'), 'headless/typings/xterm-headless.d.ts')
  writeTypedSource(stages.headless, join(outputRoot, 'headless/source'), {
    packageName: '@xterm/headless',
    exportName: 'Terminal',
    implementation: 'src/headless/public/Terminal.ts',
    typings: {
      '@xterm/xterm': 'typings/xterm.d.ts',
      '@xterm/headless': 'typings/xterm-headless.d.ts'
    }
  })
  writeTypedSource(stages.addons, join(outputRoot, 'addons/addon-serialize/source'), {
    packageName: '@xterm/addon-serialize',
    exportName: 'SerializeAddon',
    implementation: 'addons/addon-serialize/src/SerializeAddon.ts',
    typings: {
      '@xterm/xterm': 'typings/xterm.d.ts',
      '@xterm/addon-serialize': 'addons/addon-serialize/typings/addon-serialize.d.ts'
    }
  })
  writeTypedSource(stages.addons, join(outputRoot, 'addons/addon-unicode11/source'), {
    packageName: '@xterm/addon-unicode11',
    exportName: 'Unicode11Addon',
    implementation: 'addons/addon-unicode11/src/Unicode11Addon.ts',
    typings: {
      '@xterm/xterm': 'typings/xterm.d.ts',
      '@xterm/addon-unicode11': 'addons/addon-unicode11/typings/addon-unicode11.d.ts'
    }
  })
}

export async function buildXterm(packageDir = PACKAGE_DIR) {
  // Outside the repository: tools otherwise find its tsconfig and node_modules above the stage.
  // As root, pnpm points TMPDIR into node_modules during install, where esbuild ignores tsconfig files.
  const temporary = /[\\/]node_modules[\\/]/.test(tmpdir()) ? '/tmp' : tmpdir()
  const work = realpathSync(mkdtempSync(join(temporary, 'orca-xterm-build-')))
  const release = await lock(packageDir, {
    lockfilePath: join(packageDir, '.dist-build.lock'),
    realpath: false,
    stale: 30_000,
    retries: { retries: 1_000, minTimeout: 50, maxTimeout: 250 }
  })
  try {
    const outputRoot = join(work, 'output')
    // Set by build-workspace-packages.mjs; a direct `pnpm build` always compiles.
    const key = process.env.ORCA_PACKAGE_INPUTS_HASH
    if (!key || !restoreSharedOutput(key, outputRoot)) {
      await buildInto(outputRoot, join(work, 'stage'))
      // An edit made during the build must not be cached under the older source's key.
      const entry = PACKAGES.find(({ name }) => name === '@xterm/xterm')
      if (key && hashPackageInputs(PACKAGE_DIR, entry) === key) {
        saveSharedOutput(key, outputRoot)
      }
    }
    for (const directory of OUTPUT_DIRECTORIES) {
      await publish(join(outputRoot, directory), join(packageDir, directory))
    }
  } finally {
    await release()
    rmSync(work, { recursive: true, force: true, maxRetries: 5 })
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === import.meta.filename) {
  try {
    await buildXterm()
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
