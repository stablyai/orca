import { realpathSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { ORCAD_CLI_ENTRY_FILENAME } from '../../../../shared/remote-runtime/orcad-distribution/orcad-artifacts'
import { isBunCompiledExecutable } from '../../../../shared/runtime/bun-compiled-executable'
import { buildOrcaInternalChildArgs } from '../../../../shared/runtime/orcad-internal-child'
import { errorMessage } from '../../../../shared/errors/error-message'
import {
  hasStrippedCaPolicy,
  ORCA_OS_CA_POLICY_SET_ENV
} from '../../../../shared/network/os-ca-policy'
import {
  execveThisProcess,
  SERVE_SUPERVISOR_APP_ROOT_ENV
} from '../supervision/serve-supervisor-relocation'
import type {
  ResolvedActiveOrcadSlot,
  SupervisedOrcadBootBlocked
} from './serve-orcad-slot-resolution'

function canonicalPath(filePath: string): string {
  try {
    return realpathSync(filePath)
  } catch {
    return resolve(filePath)
  }
}

/** A successful re-exec replaces this process; a failed one must not boot the base tarball instead. */
export function reexecSupervisorIntoSlot(options: {
  slot: ResolvedActiveOrcadSlot
  baseAppRoot: string
  argv?: readonly string[]
  execArgv?: readonly string[]
  env?: NodeJS.ProcessEnv
  execve?: (file: string, args: string[], env: NodeJS.ProcessEnv) => void
}): { kind: 'in-slot' } | { kind: 'reexeced' } | SupervisedOrcadBootBlocked {
  const argv = options.argv ?? process.argv
  const cliEntry = join(options.slot.slotDir, ORCAD_CLI_ENTRY_FILENAME)
  const isStandalone = options.slot.nodeSha256 === null
  if (
    (argv[1] && canonicalPath(argv[1]) === canonicalPath(cliEntry)) ||
    (isStandalone &&
      isBunCompiledExecutable() &&
      canonicalPath(process.execPath) === canonicalPath(options.slot.runtime))
  ) {
    return { kind: 'in-slot' }
  }
  try {
    const nextEnv: NodeJS.ProcessEnv = {
      ...(options.env ?? process.env),
      ELECTRON_RUN_AS_NODE: '1',
      [SERVE_SUPERVISOR_APP_ROOT_ENV]: options.baseAppRoot
    }
    if (hasStrippedCaPolicy(nextEnv, ['BUN_OPTIONS'], options.execArgv ?? process.execArgv)) {
      nextEnv[ORCA_OS_CA_POLICY_SET_ENV] = '1'
    }
    delete nextEnv.BUN_OPTIONS
    delete nextEnv.BUN_BE_BUN
    const execArgs = isStandalone
      ? [options.slot.runtime, ...buildOrcaInternalChildArgs('cli', argv.slice(2))]
      : [options.slot.runtime, cliEntry, ...argv.slice(2)]
    ;(options.execve ?? execveThisProcess)(options.slot.runtime, execArgs, nextEnv)
    return { kind: 'reexeced' }
  } catch (error) {
    return {
      kind: 'blocked',
      code: 'orcad_boot_reexec_failed',
      slot: options.slot.version,
      retry: true,
      diagnostic: `Could not restart the supervisor from active server slot ${options.slot.version}: ${errorMessage(error)}`
    }
  }
}
