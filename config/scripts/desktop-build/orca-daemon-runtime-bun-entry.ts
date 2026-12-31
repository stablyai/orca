import process from 'node:process'
import {
  ORCA_INTERNAL_CHILD_FLAG,
  resolveOrcaInternalChildName
} from '../../../src/shared/runtime/orcad-internal-child'
import { enableZodJitlessForBunAot } from '../../../src/shared/schema/lazy-zod-schema'
import { excludeReservedMemoryFromCoreDumps } from './orca-runtime-core-dump'

declare const __ORCA_DAEMON_VERSION__: string

excludeReservedMemoryFromCoreDumps()
enableZodJitlessForBunAot()

async function bootDaemon(): Promise<void> {
  if (process.argv[2] === '--identity') {
    // The app checks this before it installs a download.
    process.stdout.write(`${__ORCA_DAEMON_VERSION__} ${process.platform}-${process.arch}\n`)
    return
  }
  const childName = process.argv[3] ?? ''
  if (
    process.argv[2] !== ORCA_INTERNAL_CHILD_FLAG ||
    childName !== resolveOrcaInternalChildName('daemon-entry')
  ) {
    process.stderr.write('orca-daemon-runtime only runs the terminal daemon\n')
    process.exit(1)
  }
  // Bun read these before JS started; terminals must not inherit them.
  delete process.env.BUN_OPTIONS
  delete process.env.BUN_JSC_forceRAMSize
  process.argv = [process.argv[0] ?? process.execPath, process.execPath, ...process.argv.slice(4)]
  await import('../../../src/main/daemon/daemon-entry')
}

void bootDaemon().catch((error: unknown) => {
  console.error('[orca-daemon-runtime] Fatal startup error:', error)
  process.exit(1)
})
