import { availableParallelism } from 'node:os'
import { readFile, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { runProcess } from '@orca/process-host'
import { relativizeSharedImports } from './relative-shared-imports.mjs'
import { describeProcessFailure } from '../tool-invocation/process-failure-message.mjs'
import { isDirectInvocation } from '../tool-invocation/script-entry-detection.mjs'
import { supportsTsrs } from '../typecheck/project-execution/tsrs-typecheck-compiler.mjs'
import { darkBuildMarkerFileNames, darkBuildMarkers } from '../../dark-build-switches.cjs'
import {
  resolveProjectCompiler,
  resolveTypecheckBunExecutable,
  runTypecheckProjects,
  selectTypecheckCompiler
} from '../typecheck/project-execution/run-typecheck-projects-in-parallel.mjs'

const ROOT = fileURLToPath(new URL('../../..', import.meta.url))
const CONFIG = 'config/tsconfig.build.cli.json'

const CHAT_APPS = 'shared/plugins/contributions/plugin-chat-app-contribution.js'
const CHAT_APPS_SWITCH =
  /typeof ORCA_CHAT_APP_PLUGINS !== ['"]undefined['"] && ORCA_CHAT_APP_PLUGINS (?:!== ['"]off|=== ['"]main)['"]/g

/** The compiler has no defines, so a dark test build gets its switch here, and the mark that keeps it
 *  out of a release. */
async function applyDarkBuildSwitches(outDir) {
  const file = join(outDir, CHAT_APPS)
  const code = await readFile(file, 'utf8')
  if (code.match(CHAT_APPS_SWITCH)?.length !== 2) {
    throw new Error(
      `${CHAT_APPS} does not have its two switches, so nobody can tell whether it is on`
    )
  }
  // The mark is there for as long as the switched-on file can be.
  if (process.env.ORCA_CHAT_APP_PLUGINS === 'main') {
    for (const { fileName, text } of darkBuildMarkers()) {
      await writeFile(join(outDir, 'cli', fileName), text)
    }
    await writeFile(file, code.replace(CHAT_APPS_SWITCH, 'true'))
    return
  }
  for (const fileName of darkBuildMarkerFileNames()) {
    await rm(join(outDir, 'cli', fileName), { force: true })
  }
}

export async function buildCli({
  root = ROOT,
  outDir = 'out',
  check = runTypecheckProjects,
  execute = runProcess,
  compiler = process.env.ORCA_CLI_BUILD_COMPILER ?? (supportsTsrs() ? 'tsrs' : 'bun'),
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
      args: [join(dirname(manifest), 'bin', 'tsrs'), '--fast', ...emitArguments, '--noEmitOnError'],
      cwd: root,
      stdio: 'inherit',
      timeoutMs: null
    })
    if (result.code !== 0) {
      throw new Error(`CLI compilation failed: ${describeProcessFailure(result)}`)
    }
    relativizeSharedImports(resolve(root, outDir))
    await applyDarkBuildSwitches(resolve(root, outDir))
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
  relativizeSharedImports(resolve(root, outDir))
  await applyDarkBuildSwitches(resolve(root, outDir))
}

if (isDirectInvocation(import.meta.url, process.argv[1])) {
  try {
    await buildCli()
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
