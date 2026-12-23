import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  resolveTypecheckBunExecutable,
  resolveTypecheckCommand,
  selectTypecheckCompiler
} from '../../config/scripts/typecheck/project-execution/run-typecheck-projects-in-parallel.mjs'

const root = fileURLToPath(new URL('../..', import.meta.url))

// Run from the mobile cwd for relative diagnostics; ORCA_MOBILE_TYPECHECK_COMPILER selects auto|tsrs|bun|native.
export function resolveMobileTypecheckCommand(project, cwd = process.cwd()) {
  const requested = process.env.ORCA_MOBILE_TYPECHECK_COMPILER ?? 'auto'
  if (!/^(auto|tsrs|bun|native)$/.test(requested)) {
    throw new Error(`Unknown mobile typecheck compiler: ${requested}`)
  }
  const selection = selectTypecheckCompiler(requested, {
    root,
    resolveBunExecutable: resolveTypecheckBunExecutable,
    fallbackHint: 'set ORCA_MOBILE_TYPECHECK_COMPILER=native'
  })
  const command = resolveTypecheckCommand(resolve(cwd, project), {
    ...selection,
    bunThreads: 2,
    cwd,
    root
  })
  return { ...command, cwd, compiler: selection.compiler }
}
