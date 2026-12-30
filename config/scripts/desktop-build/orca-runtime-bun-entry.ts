import process from 'node:process'
import {
  isOrcaInternalChildName,
  ORCA_INTERNAL_CHILD_FLAG,
  PROVIDER_SUPERVISOR_ENTRY
} from '../../../src/shared/runtime/orcad-internal-child'
import { enableZodJitlessForBunAot } from '../../../src/shared/schema/lazy-zod-schema'
import { excludeReservedMemoryFromCoreDumps } from './orca-runtime-core-dump'
import { probeSqlite, loadBundledSqlite } from './orca-runtime-sqlite'

excludeReservedMemoryFromCoreDumps()
enableZodJitlessForBunAot()

async function runCli(args: readonly string[]): Promise<void> {
  try {
    loadBundledSqlite()
  } catch {
    // Most commands never open a database; Bun reports the failed library to any that does.
  }
  process.argv = [process.argv[0] ?? process.execPath, process.execPath, ...args]
  const cliCwd =
    typeof process.env.ORCA_CLI_CWD === 'string' && process.env.ORCA_CLI_CWD.length > 0
      ? process.env.ORCA_CLI_CWD
      : process.cwd()
  if (args[0] === 'mcp' && args[1] === 'stdio-bridge') {
    const { main } = await import('../../../src/cli/index')
    await main([...args], cliCwd)
    return
  }
  await import('../../../src/cli/runtime/app-launch/packaged-cli-interpreter')
  const { runCliExecutable } = await import('../../../src/cli/cli-main')
  await runCliExecutable([...args], cliCwd)
}

async function bootDesktopBunAotRuntime(): Promise<void> {
  if (process.argv[2] === PROVIDER_SUPERVISOR_ENTRY) {
    const { superviseProvider } =
      await import('../../../src/main/provider-process/provider-supervisor-entry')
    await superviseProvider()
    return
  }
  if (process.argv[2] === ORCA_INTERNAL_CHILD_FLAG) {
    const childName = process.argv[3] ?? ''
    const remainingArgs = process.argv.slice(4)
    if (process.platform === 'darwin' && childName === 'terminal-preview-probe') {
      const { probeTerminalPreview } =
        await import('../../../src/main/daemon/resident/preview-entry')
      probeTerminalPreview()
      process.stdout.write('VT ready\n')
      return
    }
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
      await runCli(remainingArgs)
      return
    }
    // Bun reads BUN_OPTIONS before JS starts; clear our internal --smol marker on non-CLI internal children only.
    if (process.env.BUN_OPTIONS === '--smol') {
      delete process.env.BUN_OPTIONS
    }
    loadBundledSqlite()
    if (
      process.platform === 'darwin' &&
      childName === 'daemon-entry' &&
      process.env.ORCA_MAC_TERMINAL_PREVIEW === '1'
    ) {
      const { enableTerminalPreview } =
        await import('../../../src/main/daemon/resident/preview-entry')
      await enableTerminalPreview(remainingArgs)
    }
    const { dispatchOrcadInternalMainChild } =
      await import('../orcad-distribution/server-bundle/orcad-internal-child-dispatch')
    await dispatchOrcadInternalMainChild(childName, remainingArgs)
    return
  }

  // Default mode: act directly as the `orca` CLI binary.
  await runCli(process.argv.slice(2))
}

void bootDesktopBunAotRuntime().catch((error: unknown) => {
  console.error('[orca-runtime] Fatal startup error:', error)
  process.exit(1)
})
