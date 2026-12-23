import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { availableParallelism } from 'node:os'
import { basename, dirname, join, relative, resolve } from 'node:path'

const cloudRoot = resolve(import.meta.dirname, '..')
const cloudRequire = createRequire(join(cloudRoot, 'package.json'))

function supportsTsrs(platform = process.platform, arch = process.arch) {
  return (
    (platform === 'darwin' && arch === 'arm64') ||
    (platform === 'linux' && (arch === 'arm64' || arch === 'x64'))
  )
}

function parseProjectArg(argv) {
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if ((arg === '-p' || arg === '--project') && argv[i + 1]) {
      return argv[i + 1]
    }
    if (arg.startsWith('--project=')) {
      return arg.slice('--project='.length)
    }
  }
  return 'tsconfig.json'
}

function resolveBin(pkg, binName) {
  const manifestPath = cloudRequire.resolve(`${pkg}/package.json`)
  const { bin, version } = JSON.parse(readFileSync(manifestPath, 'utf8'))
  const rel = typeof bin === 'string' ? bin : bin[binName]
  return { executable: join(dirname(manifestPath), rel), version }
}

const requested = process.env.ORCA_CLOUD_TYPECHECK_COMPILER ?? 'auto'
if (!['auto', 'tsrs', 'bun', 'native'].includes(requested)) {
  console.error(`Unknown ORCA_CLOUD_TYPECHECK_COMPILER: ${requested}`)
  process.exit(1)
}

const compiler = requested === 'auto' ? (supportsTsrs() ? 'tsrs' : 'bun') : requested
const project = parseProjectArg(process.argv.slice(2))
const cwd = process.cwd()

let program
let args

if (compiler === 'tsrs') {
  const { executable, version } = resolveBin('tsrs', 'tsrs')
  const projectRel = relative(cloudRoot, resolve(cwd, project))
  const identity = createHash('sha256').update(projectRel).digest('hex').slice(0, 12)
  const cacheDir = join(cloudRoot, '.cache', 'typecheck', 'tsrs', version)
  mkdirSync(cacheDir, { recursive: true })
  program = process.execPath
  args = [
    executable,
    '--fast',
    '--noEmit',
    '-p',
    project,
    '--composite',
    'false',
    '--incremental',
    'true',
    '--tsBuildInfoFile',
    join(cacheDir, `${basename(project, '.json')}-${identity}.tsbuildinfo`)
  ]
} else if (compiler === 'bun') {
  const { executable } = resolveBin('bun', 'bun')
  program = executable
  args = [
    'check',
    '-p',
    project,
    '--threads',
    String(Math.min(4, availableParallelism())),
    '--no-pretty',
    '--all'
  ]
} else {
  const { executable } = resolveBin('typescript', 'tsc')
  program = process.execPath
  args = [executable, '--noEmit', '-p', project]
}

const result = spawnSync(program, args, { cwd, stdio: 'inherit' })
if (result.error) {
  console.error(result.error.message)
  process.exit(1)
}
if (result.signal) {
  process.kill(process.pid, result.signal)
}
process.exit(result.status ?? 1)
