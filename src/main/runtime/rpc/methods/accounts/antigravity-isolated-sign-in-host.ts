import { randomUUID } from 'node:crypto'
import { mkdir } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import {
  normalizeAntigravityProxyBypassRules,
  normalizeAntigravityProxyUrl,
  redactAntigravityProxyUrl
} from '../../../../../shared/agent-accounts/antigravity/antigravity-account-proxy'
import { resolveAntigravityChatAuthConfig } from '../../../../../shared/agent-accounts/antigravity/antigravity-chat-auth-config'
import { ANTIGRAVITY_ACP_HOME } from '../../../../../shared/agent-session/lifecycle/provider-handles/antigravity-session-origin'
import { acpHostBackendInput } from '../../../../acp/launch/acp-launch-command'
import {
  applyAntigravityAccountProxyEnv,
  type ResolvedAntigravityAccountProxy
} from '../../../../antigravity/antigravity-account-proxy-env'
import { ANTIGRAVITY_LAUNCH_SPEC } from '../../../../antigravity/antigravity-acp-launch-spec'
import { agyGoogleSignInEnv } from '../../../../antigravity/antigravity-chat-credential'
import type { AntigravityChatSignInHost } from '../../../../antigravity/antigravity-chat-sign-in'
import {
  antigravityIsolatedAcpTokenPath,
  antigravityIsolatedFileStorageEnv,
  antigravityIsolatedProfileDir,
  antigravitySignInStagingRoot,
  hydrateAntigravityIsolatedProfile
} from '../../../../antigravity/antigravity-isolated-profile'
import { fetchGoogleIdentity } from '../../../../antigravity/google-userinfo-identity'
import { getAntigravityAccountService } from '../../../../antigravity/native-account-host'
import { parseAntigravityNativeCredential } from '../../../../antigravity/native-credential-codec'
import { readAntigravityCredentialFile } from '../../../../antigravity/native-file-credentials'
import { inspectProcessSignal } from '../../../../daemon/endpoint/identity/daemon-process-inspection'
import {
  ensureOwnedTempStagingRoot,
  removeOwnedDirectory,
  sweepExpiredOwnedDirectories
} from '../../../../filesystem/owned-temp-staging-root'
import { getProfileUserDataPath } from '../../../../orca-profiles/profile-storage-paths'
import { resolveHostStructuredAgentLaunchEnvironment } from '../../../agent-session/launch/structured-agent-launch-support'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import * as loginChange from './agy-login-change'
import { releaseIdleAgyChatsForAccount } from './antigravity-chat-backend'

const STAGING_CRASH_GRACE_MS = 5 * 60_000

export type IsolatedAntigravitySignInOptions = {
  reauthAccountId?: string
  proxyUrl?: string | null
  proxyBypassRules?: string | null
}

/** Validates sign-in proxy and re-auth target up front (Fail-Closed) before spawning agy. */
export async function resolveIsolatedSignInPlan(
  options: IsolatedAntigravitySignInOptions
): Promise<{
  effectiveProxy: ResolvedAntigravityAccountProxy | null
  proxyUrlToSave: string | null | undefined
  proxyBypassToSave: string | null | undefined
}> {
  const { reauthAccountId, proxyUrl, proxyBypassRules } = options
  if (proxyUrl !== undefined) {
    const normalizedUrl = normalizeAntigravityProxyUrl(proxyUrl)
    if (!normalizedUrl.ok) {
      throw new Error(normalizedUrl.message)
    }
    const normalizedBypass = normalizeAntigravityProxyBypassRules(proxyBypassRules)
    if (!normalizedBypass.ok) {
      throw new Error(normalizedBypass.message)
    }
    if (reauthAccountId) {
      const service = await getAntigravityAccountService({ runtime: 'host' })
      const existing = await service.readAccountLaunchCredential(reauthAccountId)
      if (!existing) {
        throw new Error('Antigravity account was not found.')
      }
    }
    return {
      effectiveProxy: normalizedUrl.value
        ? {
            kind: 'configured',
            proxyUrl: normalizedUrl.value,
            bypassRules: normalizedBypass.rules,
            redacted: redactAntigravityProxyUrl(normalizedUrl.value)
          }
        : null,
      proxyUrlToSave: normalizedUrl.value || null,
      proxyBypassToSave: normalizedUrl.value ? normalizedBypass.value || null : null
    }
  }
  if (reauthAccountId) {
    const service = await getAntigravityAccountService({ runtime: 'host' })
    const existing = await service.readAccountLaunchCredential(reauthAccountId)
    if (!existing) {
      throw new Error('Antigravity account was not found.')
    }
    if (existing.proxy?.kind === 'invalid') {
      throw new Error(existing.proxy.message)
    }
    return {
      effectiveProxy: existing.proxy,
      proxyUrlToSave: undefined,
      proxyBypassToSave: undefined
    }
  }
  return {
    effectiveProxy: null,
    proxyUrlToSave: undefined,
    proxyBypassToSave: undefined
  }
}

async function createSignInStagingDir(stateDirectory: string): Promise<string> {
  const root = antigravitySignInStagingRoot(stateDirectory)
  if (!(await ensureOwnedTempStagingRoot(root))) {
    throw new Error('Antigravity sign-in needs a private staging directory.')
  }
  await sweepExpiredOwnedDirectories(root, {
    nowMs: Date.now(),
    ttlMs: STAGING_CRASH_GRACE_MS,
    ownsEntry: (name) => {
      const match = /^run-([1-9]\d*)-[0-9a-f-]+$/i.exec(name)
      return match !== null && inspectProcessSignal(Number(match[1])) === 'missing'
    }
  })
  const stagingDir = join(root, `run-${process.pid}-${randomUUID()}`)
  await mkdir(stagingDir, { recursive: true, mode: 0o700 })
  return stagingDir
}

/** Runs `agy acp --login` in an isolated staging dir with Fail-Closed proxy and zero disturbance to live accounts. */
export function createIsolatedAgySignInHost(
  runtime: OrcaRuntimeService,
  options: IsolatedAntigravitySignInOptions,
  plan: Awaited<ReturnType<typeof resolveIsolatedSignInPlan>>
): AntigravityChatSignInHost {
  let stagingDir: string | null = null
  let savedAccountId: string | null = null
  let selectedFirst = false
  let lastLaunchEnv: Record<string, string> = {}

  return {
    agy: async () => {
      const stateDirectory = getProfileUserDataPath()
      const settings = runtime.requireStore().getSettings()
      const shellEnv = await resolveHostStructuredAgentLaunchEnvironment('antigravity', settings)
      const input = await acpHostBackendInput(
        ANTIGRAVITY_LAUNCH_SPEC,
        shellEnv,
        stateDirectory,
        settings
      )
      if (!input || !isAbsolute(input.command)) {
        throw new Error('agy is not installed on this host. Install it, then sign in again.')
      }
      stagingDir = await createSignInStagingDir(stateDirectory)
      const baseSignInEnv = agyGoogleSignInEnv(input.env, input.envToDelete)
      const withIsolated = {
        ...baseSignInEnv,
        ...antigravityIsolatedFileStorageEnv(stagingDir)
      }
      const proxied = applyAntigravityAccountProxyEnv(
        withIsolated,
        [],
        plan.effectiveProxy,
        process.platform
      )
      lastLaunchEnv = proxied.env
      return {
        command: input.command,
        args: [
          'acp',
          '--login',
          '--gemini-dir',
          stagingDir,
          '--app-data-dir',
          ANTIGRAVITY_ACP_HOME
        ],
        env: proxied.env
      }
    },
    verifyAndSave: async () => {
      if (!stagingDir) {
        throw new Error('Antigravity sign-in staging directory was not created.')
      }
      const tokenPath = antigravityIsolatedAcpTokenPath(stagingDir)
      const raw = await readAntigravityCredentialFile(tokenPath)
      if (!raw) {
        throw new Error('Antigravity finished sign-in without saving a credential.')
      }
      const parsed = parseAntigravityNativeCredential(raw)
      const identity =
        parsed.identity ??
        (parsed.accessToken
          ? await fetchGoogleIdentity(parsed.accessToken, plan.effectiveProxy)
          : null)
      const identified = { ...parsed, identity }
      const service = await getAntigravityAccountService({ runtime: 'host' })
      const upserted = await service.upsertIsolatedAccountCredential({
        credential: identified,
        ...(options.reauthAccountId ? { reauthAccountId: options.reauthAccountId } : {}),
        ...(plan.proxyUrlToSave !== undefined ? { proxyUrl: plan.proxyUrlToSave } : {}),
        ...(plan.proxyBypassToSave !== undefined
          ? { proxyBypassRules: plan.proxyBypassToSave }
          : {})
      })
      savedAccountId = upserted.account.id
      selectedFirst = upserted.selectedFirst
      const stateDirectory = getProfileUserDataPath()
      const settings = runtime.requireStore().getSettings()
      await hydrateAntigravityIsolatedProfile({
        profileDir: antigravityIsolatedProfileDir(stateDirectory, upserted.account.id),
        account: upserted.account,
        auth: resolveAntigravityChatAuthConfig(settings.antigravityChatAuth),
        env: lastLaunchEnv,
        role: 'chat'
      })
      // Retire ONLY this account's pooled servers; never disturb concurrently running accounts/Bots.
      releaseIdleAgyChatsForAccount(upserted.account.id)
    },
    beforeSignedIn: () => {
      loginChange.forgetAgyLogin(runtime, { signedIn: true })
    },
    signedIn: async () => {
      if (savedAccountId && !options.reauthAccountId && selectedFirst) {
        const service = await getAntigravityAccountService({ runtime: 'host' })
        await service.selectAccount(savedAccountId).catch(() => undefined)
      }
      void loginChange.refreshAntigravityUsageAfterSignIn(runtime, null)
    },
    cleanup: async () => {
      if (stagingDir) {
        const toRemove = stagingDir
        stagingDir = null
        await removeOwnedDirectory(toRemove).catch(() => undefined)
      }
    }
  }
}
