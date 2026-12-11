import { stat } from 'node:fs/promises'
import { runProcess } from '@orca/process-host'
import { stripAnsiEscapeSequences } from '../../../../shared/terminal/protocol/escape/ansi-escape-sequences'
import { TUI_AGENT_CONFIG } from '../../../../shared/agent-launch/catalog/tui-agent-config'
import {
  DEFAULT_MUSE_QUOTA_PROBE_SETTINGS,
  isMuseQuotaReadingStale,
  normalizeMuseQuotaProbeSettings,
  type MuseQuotaProbeSettings
} from '../../../../shared/agent-usage/rate-limits/muse-quota-probe-settings'
import type { ProviderRateLimits } from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { resolveCommandOnLocalPath } from '../../../ipc/command-path/command-path-resolver'
import { hostShellEnvironment } from '../../../runtime/agent-session/environment/structured-agent-shell-environment'
import { resolveHiddenProbeCwd, withHiddenProbeCwdRecovery } from '../../../lib/hidden-probe-cwd'
import { resolveMuseInstall } from './muse-install-layout'
import {
  defaultMuseProbeStateDir,
  deriveMuseAccountKey,
  readMuseProbeAccountRecord,
  writeMuseProbeAccountRecord
} from './muse-probe-policy'
import { coordinateMuseQuotaProbe } from './muse-probe-coordinator'
import { withMuseProbeAccountGuard } from './muse-probe-claim-lock'
import { musePassiveFailure, readOnlyMuseUsage } from './muse-read-only-usage'
import type { runMuseServeQuotaProbe } from './muse-serve-probe'

const MUSE_HELP_ARGS: readonly string[] = ['--help']
const MUSE_HELP_TIMEOUT_MS = 2_000
const MUSE_MAX_OUTPUT_BYTES = 64 * 1024
// The launcher must not self-update or start a device sign-in from a background poll.
const MUSE_PROBE_ENV = {
  MUSE_NO_AUTO_UPDATE: '1',
  MUSE_LOGIN: '0',
  MUSE_LAUNCHER_INSTALL: '0'
} as const

export type FetchMuseRateLimitsOptions = {
  signal?: AbortSignal
  runCommand?: typeof runProcess
  resolveCommand?: typeof resolveCommandOnLocalPath
  resolveEnvironment?: () => Promise<NodeJS.ProcessEnv>
  resolveCwd?: () => string
  platform?: NodeJS.Platform
  now?: () => number
  probeSettings?: Partial<MuseQuotaProbeSettings> | null
  /** Explicitly authorizes a low-cost probe when read-only quota is missing or stale. */
  allowProbe?: boolean
  /** Prior valid Muse snapshot to preserve with a stale indicator if recovery fails. */
  previousReading?: ProviderRateLimits | null
  probeStateDir?: string
  runServeProbe?: typeof runMuseServeQuotaProbe
}

// Older Muse builds treat an unknown subcommand as a prompt, so only call `usage` once help lists it.
export function museHelpListsUsageCommand(help: string): boolean {
  const commands = stripAnsiEscapeSequences(help)
    .split(/^Commands:\s*$/m)[1]
    ?.split(/^\S/m)[0]
  return commands !== undefined && /^\s+usage(?:\s{2,}|\s*$)/m.test(commands)
}

// Help-text answers for installs without `.muse-version`, keyed by launcher path, mtime and size.
let museHelpCache: { key: string; listsUsage: boolean } | null = null

async function launcherIdentity(launcherPath: string): Promise<string | null> {
  try {
    const info = await stat(launcherPath)
    return `${launcherPath}\0${info.mtimeMs}\0${info.size}`
  } catch {
    return null
  }
}

// Runs on the execution owner's machine; remote owners publish their own Muse reading.
export async function fetchMuseRateLimits(
  options: FetchMuseRateLimitsOptions = {}
): Promise<ProviderRateLimits> {
  const now = options.now ?? Date.now
  const run = options.runCommand ?? runProcess
  const resolve = options.resolveCommand ?? resolveCommandOnLocalPath
  const resolveEnvironment = options.resolveEnvironment ?? (() => hostShellEnvironment())
  const probeSettings = normalizeMuseQuotaProbeSettings(
    options.probeSettings ?? DEFAULT_MUSE_QUOTA_PROBE_SETTINGS
  )
  const allowProbe = options.allowProbe === true
  const stateDir = options.probeStateDir ?? defaultMuseProbeStateDir()
  const previousReading = options.previousReading ?? null
  const cancelled = (): ProviderRateLimits =>
    musePassiveFailure('error', 'usage-unavailable', 'Muse usage refresh was cancelled.', now())

  try {
    // Muse lives on the login-shell PATH, not Electron's.
    const env = { ...(await resolveEnvironment()), ...MUSE_PROBE_ENV }
    const program = await resolve(TUI_AGENT_CONFIG.muse.detectCmd, {
      platform: options.platform ?? process.platform,
      env
    })
    if (options.signal?.aborted) {
      return cancelled()
    }
    if (!program) {
      return musePassiveFailure(
        'unavailable',
        'cli-unavailable',
        'Muse usage is unavailable. The Muse CLI (`muse`) was not found on this machine.',
        now()
      )
    }
    const install = await resolveMuseInstall(program)
    let cwd = (options.resolveCwd ?? resolveHiddenProbeCwd)()
    const runMuseCommand = (args: readonly string[], timeoutMs: number) =>
      withHiddenProbeCwdRecovery(
        cwd,
        (probeCwd) => {
          cwd = probeCwd ?? cwd
          return run({
            program: install.program,
            env,
            cwd,
            maxOutputBytes: MUSE_MAX_OUTPUT_BYTES,
            signal: options.signal,
            args,
            timeoutMs
          })
        },
        { signal: options.signal }
      )

    const needsUpdate = (): ProviderRateLimits =>
      musePassiveFailure(
        'unavailable',
        'usage-unavailable',
        'Muse usage needs a newer Muse CLI with the `muse usage` command. Update Muse to show quota.',
        now()
      )
    if (install.kind === 'versioned') {
      if (!install.supportsUsage) {
        return needsUpdate()
      }
    } else {
      const helpKey = await launcherIdentity(install.launcherPath)
      let listsUsage =
        helpKey !== null && museHelpCache?.key === helpKey ? museHelpCache.listsUsage : null
      if (listsUsage === null) {
        const help = await runMuseCommand(MUSE_HELP_ARGS, MUSE_HELP_TIMEOUT_MS)
        if (options.signal?.aborted) {
          return cancelled()
        }
        if (help.code !== 0 || help.timedOut || help.signal !== null) {
          return musePassiveFailure(
            'error',
            'usage-unavailable',
            'Muse usage is unavailable. The Muse CLI did not answer `muse --help`.',
            now()
          )
        }
        listsUsage = museHelpListsUsageCommand(help.stdout)
        museHelpCache = helpKey === null ? museHelpCache : { key: helpKey, listsUsage }
      }
      if (!listsUsage) {
        return needsUpdate()
      }
    }

    const readVerifiedUsage = () =>
      readOnlyMuseUsage({ install, runMuseCommand, signal: options.signal, now })
    const { reading: readOnly, accountHint } = await readVerifiedUsage()
    if (options.signal?.aborted) {
      return cancelled()
    }

    const accountKey = deriveMuseAccountKey({
      env,
      accountHint
    })
    const environmentKey = deriveMuseAccountKey({ env })
    const taggedReadOnly: ProviderRateLimits = {
      ...readOnly,
      usageMetadata: {
        ...readOnly.usageMetadata,
        accountKey,
        accountIdentityVerified: accountHint !== null
      }
    }

    // Fresh passive reading: zero model quota consumed; clear any prior probe failure streak.
    if (
      taggedReadOnly.status === 'ok' &&
      !isMuseQuotaReadingStale(taggedReadOnly, now(), probeSettings.inactivityThresholdMinutes)
    ) {
      for (const key of new Set([accountKey, environmentKey])) {
        await withMuseProbeAccountGuard(stateDir, key, async () => {
          const existingRecord = await readMuseProbeAccountRecord(stateDir, key)
          const observedAt = taggedReadOnly.usageMetadata?.observedAtMs
          if (
            existingRecord &&
            existingRecord.consecutiveFailures > 0 &&
            observedAt !== undefined &&
            (existingRecord.lastFailureAtMs === null ||
              observedAt >= existingRecord.lastFailureAtMs)
          ) {
            await writeMuseProbeAccountRecord(stateDir, key, {
              ...existingRecord,
              consecutiveFailures: 0,
              lastError: null
            })
          }
        })
      }
      return {
        ...taggedReadOnly,
        usageMetadata: { ...taggedReadOnly.usageMetadata, stale: false }
      }
    }

    return await coordinateMuseQuotaProbe({
      accountKey,
      environmentKey,
      accountHint,
      stateDir,
      install,
      cwd,
      env,
      signal: options.signal,
      now,
      probeSettings,
      allowProbe,
      readOnly: taggedReadOnly,
      previousReading,
      runServeProbe: options.runServeProbe,
      verifyReadOnly: readVerifiedUsage
    })
  } catch (error) {
    if (options.signal?.aborted) {
      return cancelled()
    }
    return musePassiveFailure(
      'error',
      'cli-unavailable',
      `Muse usage is unavailable. The Muse CLI could not be started: ${error instanceof Error ? error.message : 'unknown error'}.`,
      now()
    )
  }
}
