import process from 'node:process'
import {
  GUEST_HELPER_NAMES,
  guestHelpersIdentity,
  type GuestHelperName
} from '../../../../src/shared/runtime/guest-program'
import { enableZodJitlessForBunAot } from '../../../../src/shared/schema/lazy-zod-schema'
import { excludeReservedMemoryFromCoreDumps } from '../../desktop-build/orca-runtime-core-dump'

declare const __ORCA_GUEST_HELPERS_VERSION__: string

const HELPERS: Record<GuestHelperName, () => Promise<unknown>> = {
  'hook-relay': () => import('../../../../src/wsl-guest/wsl-agent-hook-relay'),
  'browser-relay': () => import('../../../../src/wsl-guest/wsl-browser-network-relay')
}

excludeReservedMemoryFromCoreDumps()
enableZodJitlessForBunAot()

async function runHelper(): Promise<void> {
  const requested = process.argv[2]
  if (requested === '--identity') {
    process.stdout.write(`${guestHelpersIdentity(__ORCA_GUEST_HELPERS_VERSION__)}\n`)
    return
  }
  const name = GUEST_HELPER_NAMES.find((helper) => helper === requested)
  if (!name) {
    process.stderr.write(`Unknown Orca helper: ${requested ?? '(none)'}\n`)
    process.exit(64)
  }
  // Bun read these before JS started; the CLIs a helper starts must not inherit them.
  delete process.env.BUN_OPTIONS
  delete process.env.BUN_BE_BUN
  process.argv.splice(2, 1)
  await HELPERS[name]()
}

void runHelper().catch((error: unknown) => {
  console.error('[orca-guest-helpers] Fatal startup error:', error)
  process.exit(1)
})
