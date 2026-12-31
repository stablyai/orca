import { dirname } from 'node:path'
import process from 'node:process'
import {
  isOrcaInternalChildName,
  ORCA_INTERNAL_CHILD_FLAG,
  PROVIDER_SUPERVISOR_ENTRY
} from '../../../../src/shared/runtime/orcad-internal-child'
import { enableZodJitlessForBunAot } from '../../../../src/shared/schema/lazy-zod-schema'
import { excludeReservedMemoryFromCoreDumps } from '../../desktop-build/orca-runtime-core-dump'
import { loadBundledSqlite, probeSqlite } from '../../desktop-build/orca-runtime-sqlite'

excludeReservedMemoryFromCoreDumps()

declare const __ORCA_BUN_AOT__: boolean | undefined
if (typeof __ORCA_BUN_AOT__ === 'boolean' && __ORCA_BUN_AOT__) {
  enableZodJitlessForBunAot()
}

function isSingleFlag(args: readonly string[], longFlag: string, shortFlag: string): boolean {
  return args.length === 1 && (args[0] === longFlag || args[0] === shortFlag)
}

async function bootOrcadBunBinary(): Promise<void> {
  if (process.argv[2] === PROVIDER_SUPERVISOR_ENTRY) {
    const { superviseProvider } =
      await import('../../../../src/main/provider-process/provider-supervisor-entry')
    await superviseProvider()
    return
  }
  if (process.argv[2] === ORCA_INTERNAL_CHILD_FLAG) {
    const childName = process.argv[3] ?? ''
    const remainingArgs = process.argv.slice(4)
    if (childName === 'sqlite-probe') {
      loadBundledSqlite()
      process.stdout.write(`${probeSqlite()}\n`)
      return
    }
    if (!isOrcaInternalChildName(childName)) {
      process.stderr.write(`Unknown internal Orca child target: ${childName}\n`)
      process.exit(1)
    }
    if (childName === 'cli') {
      process.argv = [process.argv[0] ?? process.execPath, process.execPath, ...remainingArgs]
      const cliCwd =
        typeof process.env.ORCA_CLI_CWD === 'string' && process.env.ORCA_CLI_CWD.length > 0
          ? process.env.ORCA_CLI_CWD
          : process.cwd()
      if (
        isSingleFlag(remainingArgs, '--version', '-v') ||
        (remainingArgs[0] === 'mcp' && remainingArgs[1] === 'stdio-bridge')
      ) {
        const { main } = await import('../../../../src/cli/index')
        await main(remainingArgs, cliCwd)
      } else {
        if (remainingArgs.length > 0 && !isSingleFlag(remainingArgs, '--help', '-h')) {
          try {
            loadBundledSqlite()
          } catch {
            // Most commands never open a database; Bun reports the failed library to any that does.
          }
        }
        await import('../../../../src/cli/runtime/app-launch/packaged-cli-interpreter')
        const { runCliExecutable } = await import('../../../../src/cli/cli-main')
        await runCliExecutable(remainingArgs, cliCwd)
      }
      return
    }
    // Bun reads BUN_OPTIONS before JS starts; clear our internal --smol marker on non-CLI internal children only.
    if (process.env.BUN_OPTIONS === '--smol') {
      delete process.env.BUN_OPTIONS
    }
    loadBundledSqlite()
    const { dispatchOrcadInternalMainChild } = await import('./orcad-internal-child-dispatch')
    await dispatchOrcadInternalMainChild(childName, remainingArgs)
    return
  }

  const firstArg = process.argv[2]
  if (process.argv.length === 3) {
    if (firstArg === '--version' || firstArg === '-v') {
      const { readOrcadCliVersion } =
        await import('../../../../src/main/orcad/serve-startup/orcad-version')
      process.stdout.write(`${await readOrcadCliVersion(dirname(process.execPath))}\n`)
      return
    }
    if (firstArg === '--help' || firstArg === '-h') {
      const { ORCAD_USAGE } = await import('../../../../src/main/orcad/serve-startup/orcad-usage')
      console.log(ORCAD_USAGE)
      return
    }
  }
  loadBundledSqlite()
  await import('../../../../src/main/orcad/main')
}

void bootOrcadBunBinary().catch((error: unknown) => {
  console.error('[orcad-bun] Fatal startup error:', error)
  process.exit(1)
})
