import { availableParallelism } from 'node:os'
import { copyFileSync, existsSync, mkdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { runProcess } from '@orca/process-host'
import { describeProcessFailure } from '../tool-invocation/process-failure-message.mjs'
import { isDirectInvocation } from '../tool-invocation/script-entry-detection.mjs'
import { supportsTsrs } from '../typecheck/project-execution/tsrs-typecheck-compiler.mjs'
import {
  resolveProjectCompiler,
  resolveTypecheckBunExecutable,
  runTypecheckProjects,
  selectTypecheckCompiler
} from '../typecheck/project-execution/run-typecheck-projects-in-parallel.mjs'

const ROOT = fileURLToPath(new URL('../../..', import.meta.url))
const CONFIG = 'config/tsconfig.build.cli.json'

export async function buildCli({
  root = ROOT,
  outDir = 'out',
  check = runTypecheckProjects,
  execute = runProcess,
  compiler = process.env.ORCA_CLI_BUILD_COMPILER ?? 'bun',
  resolveBunExecutable = resolveTypecheckBunExecutable
} = {}) {
  if (compiler !== 'bun' && compiler !== 'tsrs') {
    throw new Error(`Invalid ORCA_CLI_BUILD_COMPILER: ${compiler}`)
  }
  const emitArguments = [
    '-p',
    CONFIG,
    '--outDir',
    outDir,
    '--composite',
    'false',
    '--incremental',
    'false'
  ]
  if (compiler === 'tsrs') {
    const manifest = createRequire(join(root, 'package.json')).resolve('tsrs/package.json')
    const result = await execute({
      program: process.execPath,
      args: [join(dirname(manifest), 'bin', 'tsrs'), ...emitArguments, '--noEmitOnError'],
      cwd: root,
      stdio: 'inherit',
      timeoutMs: null
    })
    if (result.code !== 0) {
      throw new Error(`CLI compilation failed: ${describeProcessFailure(result)}`)
    }
    copyWorkerAdapterAsset(root, outDir)
    return
  }
  const selection = selectTypecheckCompiler('bun', {
    root,
    resolveBunExecutable,
    fallbackHint: supportsTsrs() ? 'set ORCA_CLI_BUILD_COMPILER=tsrs' : null
  })
  const failures = await check({
    ...selection,
    root,
    projects: [{ config: CONFIG, heapGib: 2 }],
    bunThreads: availableParallelism()
  })
  if (failures.length > 0) {
    throw failures[0]
  }

  // Bun has checked this exact project; retain TypeScript's emitter without checking it twice.
  const result = await execute({
    program: process.execPath,
    args: [resolveProjectCompiler(CONFIG, root), ...emitArguments, '--noCheck'],
    cwd: root,
    stdio: 'inherit',
    timeoutMs: null
  })
  if (result.code !== 0) {
    throw new Error(`CLI emission failed: ${describeProcessFailure(result)}`)
  }
  // tsc never copies raw assets, but the packaged resolver spawns this adapter from
  // app.asar.unpacked/out/shared/** (electron-builder asarUnpack rule). Test fixtures stay put.
  copyWorkerAdapterAsset(root, outDir)
}

function copyWorkerAdapterAsset(root, outDir) {
  const adapterSource = join(root, 'src', 'shared', 'agent-launch', 'startup', 'doubao-worker-adapter.mjs')
  const adapterOutput = join(root, outDir, 'shared', 'agent-launch', 'startup', 'doubao-worker-adapter.mjs')
  // Required distribution asset (packaged resolver spawns it from app.asar.unpacked/out/shared/**):
  // a missing source must fail the build so stale out/ bytes are never mistaken for a fresh copy.
  // Old artifacts stay untouched; copy failures propagate.
  if (!existsSync(adapterSource)) {
    throw new Error(`Required worker adapter asset missing: ${adapterSource}`)
  }
  mkdirSync(dirname(adapterOutput), { recursive: true })
  copyFileSync(adapterSource, adapterOutput)
}

if (isDirectInvocation(import.meta.url, process.argv[1])) {
  try {
    await buildCli()
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
