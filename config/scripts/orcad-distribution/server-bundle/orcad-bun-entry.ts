import process from 'node:process'
import {
  isOrcaInternalChildName,
  ORCA_INTERNAL_CHILD_FLAG
} from '../../../../src/shared/runtime/orcad-internal-child'
import { enableZodJitlessForBunAot } from '../../../../src/shared/schema/lazy-zod-schema'
import { excludeReservedMemoryFromCoreDumps } from '../../desktop-build/orca-runtime-core-dump'
import { loadBundledSqlite, probeSqlite } from '../../desktop-build/orca-runtime-sqlite'
import {
  isInertAntigravityMcpConnectInvocation,
  serveInertAntigravityMcpConnect
} from '../../../../src/cli/runtime/inert-antigravity-mcp-connect'

excludeReservedMemoryFromCoreDumps()

declare const __ORCA_BUN_AOT__: boolean | undefined
if (typeof __ORCA_BUN_AOT__ === 'boolean' && __ORCA_BUN_AOT__) {
  enableZodJitlessForBunAot()
}

async function bootOrcadBunBinary(): Promise<void> {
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
      if (isInertAntigravityMcpConnectInvocation(remainingArgs, process.env)) {
        await serveInertAntigravityMcpConnect()
        return
      }
      try {
        loadBundledSqlite()
      } catch {
        // Most commands never open a database; Bun reports the failed library to any that does.
      }
      process.argv = [process.argv[0] ?? process.execPath, process.execPath, ...remainingArgs]
      const cliCwd =
        typeof process.env.ORCA_CLI_CWD === 'string' && process.env.ORCA_CLI_CWD.length > 0
          ? process.env.ORCA_CLI_CWD
          : process.cwd()
      if (remainingArgs[0] === 'mcp' && remainingArgs[1] === 'stdio-bridge') {
        const { main } = await import('../../../../src/cli/index')
        await main(remainingArgs, cliCwd)
      } else {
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

  loadBundledSqlite()
  await import('../../../../src/main/orcad/main')
}

void bootOrcadBunBinary().catch((error: unknown) => {
  console.error('[orcad-bun] Fatal startup error:', error)
  process.exit(1)
})
