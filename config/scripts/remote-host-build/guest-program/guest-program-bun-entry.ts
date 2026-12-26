import { symlinkSync, writeSync } from 'node:fs'
import { createRequire } from 'node:module'
import process from 'node:process'
import { isMainThread } from 'node:worker_threads'
import {
  POSIX_PROVIDER_SUPERVISOR_SCRIPT,
  PROVIDER_SUPERVISOR_ENTRY
} from '../../../../src/main/provider-process/provider-process-supervisor'
import {
  GUEST_HELPER_NAMES,
  GUEST_RUN_BEGAN_SUFFIX,
  GUEST_RUN_CLAIM_ENV,
  GUEST_RUN_REFUSED_EXIT_CODE,
  GUEST_TASK_NAMES,
  GUEST_TASK_RUNNING,
  guestHelpersIdentity,
  type GuestHelperName
} from '../../../../src/shared/runtime/guest-program'
import { collectGuestReaderByGrowth } from '../../../../src/main/ai-vault/scanners/opencode/reader-transport/session-scanner-opencode-sqlite-guest-collection'
import { enableZodJitlessForBunAot } from '../../../../src/shared/schema/lazy-zod-schema'
import { excludeReservedMemoryFromCoreDumps } from '../../desktop-build/orca-runtime-core-dump'

declare const __ORCA_GUEST_HELPERS_VERSION__: string

const HELPERS: Record<GuestHelperName, () => Promise<unknown>> = {
  'hook-relay': () => import('../../../../src/wsl-guest/wsl-agent-hook-relay'),
  'browser-relay': () => import('../../../../src/wsl-guest/wsl-browser-network-relay'),
  'codex-config-sync': () =>
    import('../../../../src/main/codex/configuration/settings/codex-config-sync-wsl-entry'),
  'opencode-text-task': () =>
    import('../../../../src/main/opencode/text-tasks/wsl/opencode-wsl-text-task-entry'),
  'opencode-reader-check': () =>
    import('../../../../src/main/ai-vault/scanners/opencode/reader-transport/session-scanner-opencode-sqlite-guest-check'),
  'opencode-sqlite-reader': () =>
    import('../../../../src/main/ai-vault/scanners/opencode/reader-transport/session-scanner-opencode-sqlite-process-entry'),
  'codex-history': () =>
    import('../../../../src/main/codex/history/shared-store/codex-account-history-wsl-entry'),
  'claude-profile': () =>
    import('../../../../src/main/claude-accounts/profiles/wsl/claude-profile-wsl-entry')
}

excludeReservedMemoryFromCoreDumps()
enableZodJitlessForBunAot()

/** The same script that Node takes with `-e`, which leaves only the arguments after `--` in argv. */
function superviseProvider(): void {
  process.argv.splice(1, 3)
  new Function('require', POSIX_PROVIDER_SUPERVISOR_SCRIPT)(createRequire('/'))
}

/** Tells the host, whose pipe may be gone, that this run may have changed something. */
function markRunBegan(): void {
  const claim = process.env[GUEST_RUN_CLAIM_ENV]
  delete process.env[GUEST_RUN_CLAIM_ENV]
  if (!claim) {
    return
  }
  try {
    symlinkSync('1', `${claim}${GUEST_RUN_BEGAN_SUFFIX}`)
  } catch {
    process.exit(GUEST_RUN_REFUSED_EXIT_CODE)
  }
}

async function runHelper(): Promise<void> {
  // The database reader is the only helper that starts this program as a worker.
  if (!isMainThread) {
    collectGuestReaderByGrowth()
    await HELPERS['opencode-sqlite-reader']()
    return
  }
  const requested = process.argv[2]
  if (requested === '--identity') {
    process.stdout.write(`${guestHelpersIdentity(__ORCA_GUEST_HELPERS_VERSION__)}\n`)
    return
  }
  if (requested === PROVIDER_SUPERVISOR_ENTRY) {
    superviseProvider()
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
  if (GUEST_TASK_NAMES.some((task) => task === name)) {
    markRunBegan()
    writeSync(1, `${GUEST_TASK_RUNNING}\n`)
  }
  await HELPERS[name]()
}

void runHelper().catch((error: unknown) => {
  console.error('[orca-guest-helpers] Fatal startup error:', error)
  process.exit(1)
})
