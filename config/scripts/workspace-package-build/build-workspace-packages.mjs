import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, relative, resolve, sep } from 'node:path'
import {
  isXtermBuildInput,
  OUTPUT_DIRECTORIES as XTERM_OUTPUT_DIRECTORIES
} from '../../../src/packages/xterm/scripts/xterm-bundles.mjs'
import { resolvePnpmCliInvocation } from '../tool-invocation/pnpm-cli-invocation.mjs'

const root = resolve(import.meta.dirname, '../../..')
// In build order: the xterm build runs its tools through process-host.
export const PACKAGES = [
  {
    name: '@orca/process-host',
    dir: 'src/packages/process-host',
    outputs: ['dist'],
    compilers: ['typescript', 'tsx', '@types/node']
  },
  {
    name: '@xterm/xterm',
    dir: 'src/packages/xterm',
    outputs: XTERM_OUTPUT_DIRECTORIES,
    include: isXtermBuildInput,
    compilers: [
      'typescript',
      'esbuild',
      'webpack',
      'webpack>terser-webpack-plugin>terser',
      'sixel',
      'xterm-wasm-parts'
    ]
  }
]
// Build scratch space, not inputs.
const NON_INPUTS = new Set(['node_modules', '.dist-build.lock'])

function listFiles(directory, skipped = new Set(), include, base = directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    if (NON_INPUTS.has(entry.name) || entry.name.startsWith('.dist-')) {
      return []
    }
    const path = join(directory, entry.name)
    const file = relative(base, path).split(sep).join('/')
    if (skipped.has(file) || (include && !include(file))) {
      return []
    }
    return entry.isDirectory() ? listFiles(path, skipped, include, base) : [file]
  })
}

/** Sources, manifest, build script, and the exact installed compiler and Node types. */
export function hashPackageInputs(packageDir, { outputs, compilers, include } = PACKAGES[0]) {
  const hash = createHash('sha256')
  for (const file of listFiles(packageDir, new Set(outputs), include).sort()) {
    hash
      .update(`${file}\0`)
      .update(readFileSync(join(packageDir, file)))
      .update('\0')
  }
  for (const chain of compilers) {
    const manifest = chain
      .split('>')
      .reduce(
        (parent, name) => realpathSync(createRequire(parent).resolve(`${name}/package.json`)),
        join(packageDir, 'package.json')
      )
    hash.update(`${manifest}\0`).update(readFileSync(manifest)).update('\0')
  }
  return hash.digest('hex')
}

/** Size and mtime of every output, so a deleted or edited output forces a rebuild. */
function describeOutputs(packageDir, outputs) {
  try {
    return outputs.flatMap((output) =>
      listFiles(join(packageDir, output))
        .sort()
        .map((file) => {
          const { size, mtimeMs } = statSync(join(packageDir, output, file))
          return `${output}/${file}:${size}:${mtimeMs}`
        })
    )
  } catch {
    return []
  }
}

function stampPath(packageDir) {
  return join(packageDir, 'node_modules', '.cache', 'orca-dist-stamp.json')
}

export function isPackageBuildCurrent(packageDir, inputs, { outputs: names } = PACKAGES[0]) {
  try {
    const stamp = JSON.parse(readFileSync(stampPath(packageDir), 'utf8'))
    const outputs = describeOutputs(packageDir, names)
    return (
      stamp.inputs === inputs &&
      outputs.length > 0 &&
      JSON.stringify(stamp.outputs) === JSON.stringify(outputs)
    )
  } catch {
    return false
  }
}

export function workspacePackagesCurrent(workspaceRoot) {
  try {
    return PACKAGES.every((entry) => {
      const dir = join(workspaceRoot, entry.dir)
      return isPackageBuildCurrent(dir, hashPackageInputs(dir, entry), entry)
    })
  } catch {
    return false
  }
}

function writeStamp(packageDir, inputs, names) {
  const path = stampPath(packageDir)
  mkdirSync(dirname(path), { recursive: true })
  const temporary = `${path}.${process.pid}`
  writeFileSync(temporary, JSON.stringify({ inputs, outputs: describeOutputs(packageDir, names) }))
  renameSync(temporary, path)
}

function runPackageBuild(name, inputs) {
  // Why not @orca/process-host: this builds it, so its dist may not exist yet.
  const { command, prefixArgs, shell } = resolvePnpmCliInvocation()
  const result = spawnSync(command, [...prefixArgs, '--filter', name, 'build'], {
    cwd: root,
    env: { ...process.env, ORCA_PACKAGE_INPUTS_HASH: inputs },
    stdio: 'inherit',
    shell
  })
  if (result.error) {
    throw result.error
  }
  return result.status ?? 1
}

if (process.argv[1] && realpathSync(process.argv[1]) === import.meta.filename) {
  for (const entry of PACKAGES) {
    const { name, dir } = entry
    const packageDir = join(root, dir)
    // Hashed before building: an edit during the build leaves a stale stamp, never a skipped build.
    const inputs = hashPackageInputs(packageDir, entry)
    if (isPackageBuildCurrent(packageDir, inputs, entry)) {
      continue
    }
    const status = runPackageBuild(name, inputs)
    if (status !== 0) {
      process.exit(status)
    }
    writeStamp(packageDir, inputs, entry.outputs)
  }
}
