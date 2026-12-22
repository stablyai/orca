import { AGY_FILE_STORAGE } from '../../../antigravity/profiles/agy-file-storage'
import { stderrShowsInteractiveSignIn } from './antigravity-usage-error'
import { createHash } from 'node:crypto'
import { resolveAgyBinary } from '../../../antigravity/profiles/agy-isolation-binary'
import { abortSignalWithTimeout } from '../../../lib/abort-signal-with-timeout'
import { recordProfileAttempt } from './antigravity-profile-recorder'
import { getProfileUserDataPath } from '../../../orca-profiles/profile-storage-paths'
import * as profiles from '../../../antigravity/profiles/antigravity-profile-accounts'
import { withCredentialLock } from '../../../antigravity/profiles/antigravity-profile-lock'
import { probeAgyIsolationCapability } from '../../../antigravity/profiles/agy-isolation-capability'
import * as paths from '../../../antigravity/profiles/antigravity-profile-paths'
import { isSameAntigravityLogin } from '../../../antigravity/native-account-usage-schema'
import { scrubAgyOrcaHomeEnvironment } from '../../../antigravity/antigravity-agy-orca-home-environment'
import * as usage from './antigravity-usage-command'
import { localAccountRuntimeTargetKey } from '../../../../shared/agent-accounts/local-account-runtime'
import {
  markAntigravityUsageRuntimeUnsupported,
  isAntigravityUsageRuntimeUnsupported
} from './antigravity-usage-safety'
import { parseAntigravityUsageStdout, stdoutShowsModelTurn } from './antigravity-usage-response'
import type {
  HostAntigravityRunner,
  AntigravityVersionProbeResult
} from './antigravity-usage-host-program'

const hostKey = localAccountRuntimeTargetKey({ runtime: 'host', wslDistro: null })

export async function profileUsageCapability(runner: HostAntigravityRunner, signal?: AbortSignal) {
  const { program, homePath: userHome } = runner
  if (!program || isAntigravityUsageRuntimeUnsupported(hostKey)) {
    return null
  }
  const binary = await resolveAgyBinary(program, '', signal)
  if (!binary) {
    return null
  }
  const capability = await probeAgyIsolationCapability({
    command: program,
    expectedGeneration: binary.generation,
    userHome,
    signal
  })
  return capability.status === 'supported' &&
    usage.antigravityUsageArgsForVersion(capability.version) ===
      usage.ANTIGRAVITY_USAGE_SUBCOMMAND_ARGS &&
    capability.binaryPath === binary.binaryPath
    ? { ...capability, generation: binary.generation }
    : null
}

const verifiedBearers = new Map<string, string>()
async function verifyBearer(
  dir: string,
  row: profiles.ProfileAccounts['accounts'][number],
  token: string,
  signal: AbortSignal
) {
  const { id, subject, email, updatedAt } = row
  if (!subject || !token) {
    throw new Error('Sign in again to read usage.')
  }
  const digest = createHash('sha256').update(token).digest('hex')
  const binding = JSON.stringify([id, subject, email, updatedAt, digest])
  if (verifiedBearers.get(dir) === binding) {
    return
  }
  const timeout = abortSignalWithTimeout(signal, 5000)
  const owner = await profiles.verifyProfileIdentity(token, timeout).catch(() => null)
  timeout.throwIfAborted()
  if (owner?.subject !== subject || (email && owner.email?.toLowerCase() !== email.toLowerCase())) {
    throw new Error('Could not verify the Antigravity account.')
  }
  verifiedBearers.delete(dir)
  verifiedBearers.set(dir, binding)
  if (verifiedBearers.size > 2048) {
    verifiedBearers.delete(verifiedBearers.keys().next().value!)
  }
}

const challenges = new Map<string, number>()
export const forgetChallenge = (dir: string) => challenges.delete(dir)
export const profileChallenged = (dir: string, updatedAt: number) =>
  challenges.get(dir) === updatedAt
type Run = {
  result: Promise<AntigravityVersionProbeResult | false | 'sign-in-hold'>
  controller: AbortController
  callers: number
}
const pending = new Map<string, Run>()
export async function profileUsage(
  runner: HostAntigravityRunner,
  signal?: AbortSignal,
  inactive?: { id: string; revision: string },
  explicitRefresh = false
) {
  const { program, homePath: userHome } = runner
  const store = profiles.profileAccounts()
  const state = await store.read(explicitRefresh)
  const id = inactive?.id ?? state.selectedAccountId
  if (!id) {
    return null
  }
  if (!program || isAntigravityUsageRuntimeUnsupported(hostKey)) {
    return false
  }
  signal?.throwIfAborted()
  if (inactive && (inactive.revision !== state.revision || state.selectedAccountId === id)) {
    throw new Error('Selection changed.')
  }
  if (state.byId.get(id)?.pending) {
    await store.fill(id, explicitRefresh)
  }
  const dir = await paths.requireAntigravityProfile(getProfileUserDataPath(), id, userHome)
  const key = JSON.stringify([dir, state.revision])
  const probe = async (signal: AbortSignal) => {
    const row = state.byId.get(id)
    if (!row || row.needsReauth) {
      throw new Error('Sign in again to read usage.')
    }
    if (!explicitRefresh && profileChallenged(dir, row.updatedAt)) {
      return 'sign-in-hold' as const
    }
    const capability = await profileUsageCapability(runner, signal)
    if (!capability) {
      return false as const
    }
    const read = () => profiles.readManagedLogin(state, id, userHome)
    const check = async () => {
      if ((await store.read()).revision !== state.revision) {
        throw new Error('Selection changed.')
      }
      signal.throwIfAborted()
    }
    const before = await read()
    const { unified } = before.login
    if (unified && !capability.supportsUnified) {
      throw new Error('Update agy to read this login.')
    }
    const env: Record<string, string> = {}
    for (const [name, value] of Object.entries(runner.env)) {
      if (value !== undefined && !/^(AGY_|GEMINI_|ANTIGRAVITY_|JETSKI_|BROWSER$)/i.test(name)) {
        env[name] = value
      }
    }
    scrubAgyOrcaHomeEnvironment(env, {})
    Object.assign(env, usage.ANTIGRAVITY_PROBE_ENV, {
      ...AGY_FILE_STORAGE,
      AGY_UNIFIED_LOGIN: String(unified),
      GEMINI_HOME: dir
    })
    await verifyBearer(dir, row, before.login.accessToken, signal)
    await before.assertCurrent()
    await check()
    const args = [
      '--gemini_dir',
      dir,
      '--app_data_dir',
      paths.ANTIGRAVITY_PROFILE_APP_DATA_DIR_NAME,
      ...usage.ANTIGRAVITY_USAGE_SUBCOMMAND_ARGS
    ]
    if (isAntigravityUsageRuntimeUnsupported(hostKey)) {
      return false as const
    }
    const beforeSpawn = async () => {
      await before.assertCurrent()
      await check()
      const binary = await resolveAgyBinary(program, '', signal)
      if (
        binary?.generation !== capability.generation ||
        isAntigravityUsageRuntimeUnsupported(hostKey)
      ) {
        throw new Error('Antigravity executable changed or unsupported.')
      }
    }
    recordProfileAttempt(row)
    const result = await runner.run(
      args,
      usage.ANTIGRAVITY_USAGE_TIMEOUT_MS,
      { env, beforeSpawn },
      signal
    )
    if (result.sawModelTurn || stdoutShowsModelTurn(result.stdout)) {
      markAntigravityUsageRuntimeUnsupported(hostKey)
      return false as const
    }
    if (!parseAntigravityUsageStdout(result.stdout)) {
      if ((result.timedOut || result.code !== 0) && stderrShowsInteractiveSignIn(result.stderr)) {
        challenges.set(dir, row.updatedAt)
        return 'sign-in-hold' as const
      }
      return result
    }
    await before.assertLocation()
    const after = await read()
    if (!isSameAntigravityLogin(before.login, after.login)) {
      throw new Error('Login changed.')
    }
    await verifyBearer(dir, row, after.login.accessToken, signal)
    await after.assertCurrent()
    await check()
    recordProfileAttempt(row)
    challenges.delete(dir)
    return result
  }
  let run = pending.get(key)
  if (!run || run.controller.signal.aborted) {
    const controller = new AbortController()
    const result = paths
      .withAntigravityProfileLock(dir, () =>
        withCredentialLock(dir, () => probe(controller.signal))
      )
      .finally(() => {
        if (pending.get(key)?.controller === controller) {
          pending.delete(key)
        }
      })
    run = { controller, result, callers: 0 }
    pending.set(key, run)
  }
  run.callers++
  const cancel = () => {
    if (!--run.callers) {
      run.controller.abort()
    }
  }
  signal?.addEventListener('abort', cancel, { once: true })
  if (signal?.aborted) {
    cancel()
  }
  return run.result.finally(() => signal?.removeEventListener('abort', cancel))
}
