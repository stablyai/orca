import type { SshConnectionStatus, SshTarget } from '#shared/remote-runtime/ssh/ssh-types'
import {
  explicitSshUsername,
  isOpenSshConfigBackedTarget
} from '../system-transport/system-ssh-args'
import { buildConnectConfig } from './ssh-connect-config'
import {
  hasUnreadableIdentityFile,
  withSkippedIdentityFileDetail,
  type SkippedIdentityFiles
} from '../authentication/ssh-auth-resolution'
import {
  recoverFailedSsh2Attempt,
  type Ssh2CredentialFallbackHost
} from '../authentication/ssh2-credential-fallback'
import type { SshSignIn } from '../authentication/ssh-sign-in'
import { isHostKeyVerificationError } from '../host-keys/ssh-host-key-decision'
import { createSshCredentialDeclinedError } from '../authentication/ssh-credential-decline'
import {
  isAgentFallbackError,
  isAuthError,
  isGssapiOnlyDenial,
  isMissingPassphraseError
} from './reconnect/ssh-reconnect-error-classification'
import { resolveWithSshG } from '../config/ssh-g-config-resolution'
import { resolveEffectiveProxy } from '../system-transport/ssh-proxy-command'
import {
  requiresSystemSshForSecurityKey,
  shouldUseSystemSshTransport
} from '../system-transport/ssh-transport-selection'
import { findSystemSshForSecurityKey } from '../system-transport/system-ssh-binary'
import type { SshConnectAttempts } from './ssh-connect-attempts'
import type { Ssh2Session } from './ssh2-session'
import type { SystemSshSession } from './system-ssh-session'

type SshDialHost = {
  target: SshTarget
  attempts: Pick<SshConnectAttempts, 'isCurrent' | 'assertCurrent'>
  signIn: Pick<
    SshSignIn,
    | 'restartPrompts'
    | 'resetChallenge'
    | 'canPrompt'
    | 'cachedPassphrase'
    | 'cachedPassword'
    | 'cachePassphrase'
    | 'cachePassword'
    | 'markCachedPasswordRefused'
    | 'isChallengeCancelled'
    | 'isLastQuestionDeclined'
    | 'requestCredential'
  >
  ssh2: Pick<
    Ssh2Session,
    | 'beginAttempt'
    | 'useResolvedConfig'
    | 'connect'
    | 'spawnProxy'
    | 'respawnProxy'
    | 'killProxy'
    | 'isPinnedByOrcaHostKeyStore'
  >
  systemSsh: Pick<SystemSshSession, 'connect' | 'reset'>
  publishStatus: (status: SshConnectionStatus) => void
}

/** One connect attempt: picks system SSH or ssh2 for the host, then walks the sign-in fallbacks. */
export async function dialSsh(host: SshDialHost, connectGeneration: number): Promise<void> {
  const { target, attempts, signIn, ssh2, systemSsh } = host
  const signal = signIn.restartPrompts()
  host.publishStatus('connecting')
  ssh2.beginAttempt()
  signIn.resetChallenge()

  const resolved = await resolveWithSshG(target.configHost || target.label, {
    username: explicitSshUsername(target),
    signal
  }).catch(() => null)
  attempts.assertCurrent(connectGeneration)
  ssh2.useResolvedConfig(resolved)
  const usesConfiguredSystemTransport = shouldUseSystemSshTransport(target, resolved)
  const requiresSecurityKeyTransport = await requiresSystemSshForSecurityKey(
    target,
    resolved,
    signal
  )
  attempts.assertCurrent(connectGeneration)
  if (usesConfiguredSystemTransport || requiresSecurityKeyTransport) {
    const securityKeySshPath = requiresSecurityKeyTransport
      ? await findSystemSshForSecurityKey({ host: target.configHost || target.host })
      : null
    attempts.assertCurrent(connectGeneration)
    await systemSsh.connect(connectGeneration, resolved, false, securityKeySshPath)
    return
  }
  let gssapiProbeError: unknown
  // ssh2 lacks GSSAPI; config-backed Kerberos hosts try OpenSSH SSO before credential fallback.
  if (
    isOpenSshConfigBackedTarget(target) && resolved
      ? resolved.gssapiAuthentication === true
      : target.gssapiAuthentication === true
  ) {
    try {
      await systemSsh.connect(connectGeneration, resolved, true)
      return
    } catch (probeErr) {
      if (!attempts.isCurrent(connectGeneration)) {
        throw probeErr
      }
      gssapiProbeError = probeErr
    }
  }
  // Clear failed system transport after synchronous spawn throws so exec/SFTP cannot keep routing through it.
  systemSsh.reset()
  if (isGssapiOnlyDenial(gssapiProbeError)) {
    throw gssapiProbeError
  }

  const skippedIdentityFiles: SkippedIdentityFiles = new Map()
  const config = buildConnectConfig(target, resolved, { skippedIdentityFiles })
  const effectiveProxy = resolveEffectiveProxy(target, resolved)
  if (effectiveProxy) {
    ssh2.spawnProxy(config, effectiveProxy)
  }
  if (signIn.cachedPassphrase) {
    config.passphrase = signIn.cachedPassphrase
  }
  if (signIn.cachedPassword) {
    config.password = signIn.cachedPassword
  }

  try {
    await ssh2.connect(config, connectGeneration)
  } catch (err) {
    await recoverFailedSsh2Attempt(
      err,
      { config, resolved, effectiveProxy, skippedIdentityFiles, gssapiProbeError },
      credentialFallbackHost(host, connectGeneration)
    ).catch((finalErr: unknown) => {
      if (
        signIn.isLastQuestionDeclined &&
        finalErr instanceof Error &&
        !isHostKeyVerificationError(finalErr) &&
        (isAgentFallbackError(finalErr) || isMissingPassphraseError(finalErr)) &&
        !(isAuthError(finalErr) && hasUnreadableIdentityFile(skippedIdentityFiles))
      ) {
        throw createSshCredentialDeclinedError(target.id, target.label)
      }
      throw withSkippedIdentityFileDetail(finalErr, skippedIdentityFiles)
    })
  }
}

function credentialFallbackHost(
  { target, attempts, signIn, ssh2, systemSsh }: SshDialHost,
  connectGeneration: number
): Ssh2CredentialFallbackHost {
  const isCurrentAttempt = (): boolean => attempts.isCurrent(connectGeneration)
  return {
    target,
    hasCredentialPrompter: () => signIn.canPrompt,
    cachedPassphrase: () => signIn.cachedPassphrase,
    cachedPassword: () => signIn.cachedPassword,
    setCachedPassphrase: (value) => signIn.cachePassphrase(value),
    setCachedPassword: (value) => signIn.cachePassword(value),
    markCachedPasswordRefused: () => signIn.markCachedPasswordRefused(),
    isKeyboardInteractiveCancelled: () => signIn.isChallengeCancelled,
    isLastQuestionDeclined: () => signIn.isLastQuestionDeclined,
    isCurrentAttempt,
    connect: (config) => ssh2.connect(config, connectGeneration),
    respawnProxy: (config, proxy) => ssh2.respawnProxy(config, proxy, connectGeneration),
    killProxyIfCurrent: () => {
      if (isCurrentAttempt()) {
        ssh2.killProxy()
      }
    },
    isPinnedByOrcaHostKeyStore: () => ssh2.isPinnedByOrcaHostKeyStore(connectGeneration),
    probeSystemSsh: (resolved, gssapiOnly) =>
      systemSsh.connect(connectGeneration, resolved, gssapiOnly),
    resetSystemTransportIfCurrent: () => {
      if (isCurrentAttempt()) {
        systemSsh.reset()
      }
    },
    requestCredential: (kind, detail) => signIn.requestCredential(kind, detail, connectGeneration)
  }
}
