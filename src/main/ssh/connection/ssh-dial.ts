import { isAbsolute } from 'node:path'
import type { SshConnectionStatus, SshTarget } from '#shared/remote-runtime/ssh/ssh-types'
import {
  appendSshTargetDestinationArgs,
  explicitSshUsername,
  isOpenSshConfigBackedTarget
} from '../system-transport/system-ssh-args'
import { forwardedAgentOption } from '../system-transport/system-ssh-host-key-args'
import { buildConnectConfig, resolveEffectiveSshEndpoint } from './ssh-connect-config'
import {
  resolveAgentSocket,
  withSkippedIdentityFileDetail,
  type SkippedIdentityFiles
} from '../authentication/ssh-auth-resolution'
import {
  recoverFailedSsh2Attempt,
  type Ssh2CredentialFallbackHost
} from '../authentication/ssh2-credential-fallback'
import type { SshSignIn } from '../authentication/ssh-sign-in'
import { isGssapiOnlyDenial } from './reconnect/ssh-reconnect-error-classification'
import {
  resolveWithSshG,
  resolveSelectedSshConfig,
  supportsKnownHostsCommand,
  type SshResolvedConfig,
  sshConfigFileOverride
} from '../config/ssh-g-config-resolution'
import { resolveEffectiveProxy } from '../system-transport/ssh-proxy-command'
import {
  pinSystemSshHostKey,
  type SystemSshHostKeyPolicy
} from '../host-keys/system-ssh-host-key-pin'
import { hostKeyPolicyForOwner } from '../host-keys/ssh-host-key-decision'
import {
  findPostQuantumIdentityKeyType,
  requiresSystemSshForSecurityKey,
  shouldUseSystemSshTransport
} from '../system-transport/ssh-transport-selection'
import {
  findSystemSshForKeyType,
  findSystemSshForSecurityKey
} from '../system-transport/system-ssh-binary'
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
  systemSsh: Pick<SystemSshSession, 'connect' | 'reset' | 'aliasClaimedByConfig'>
  publishStatus: (status: SshConnectionStatus) => void
}

/** Check the selected client's actual parser when backslashes could be unescaped. */
async function admittedForwarding(
  target: SshTarget,
  original: SshResolvedConfig | null,
  selected: SshResolvedConfig,
  sshPath: string,
  signal: AbortSignal
): Promise<Pick<SystemSshHostKeyPolicy, 'forwardAgent' | 'legacyAgentPath'>> {
  // A ForwardAgent socket path is a separate native OpenSSH grant.
  const agent =
    original?.forwardAgent && selected.forwardAgent && resolveAgentSocket(target, original)
  if (
    !agent ||
    !isAbsolute(agent) ||
    /[\r\n\0]|\$\{/.test(agent) ||
    agent !== resolveAgentSocket(target, selected)
  ) {
    return { forwardAgent: false }
  }
  if (!agent.includes('\\')) {
    return { forwardAgent: agent }
  }
  for (const legacy of [false, true]) {
    if (legacy && agent.includes('"')) {
      break
    }
    const args = ['-F', 'none', '-G', '-o', forwardedAgentOption(agent, legacy), '--', 'localhost']
    const parsed = await resolveSelectedSshConfig(args, signal, sshPath)
    signal.throwIfAborted()
    if (parsed?.identityAgent === agent) {
      return { forwardAgent: agent, legacyAgentPath: legacy }
    }
  }
  return { forwardAgent: false }
}

// HostKeyAlias has no "unset" option. Supplying the hostname as an alias
// would remove native port fallback and change certificate verification.
function preserveImplicitLookup(
  target: SshTarget,
  selected: SshResolvedConfig,
  sshPath: string,
  session: AbortSignal,
  policy: SystemSshHostKeyPolicy
): SystemSshHostKeyPolicy {
  if (selected.hostKeyAlias || policy.legacyHostKeyAlias) {
    return policy
  }
  const args = policy.configFile ? ['-F', policy.configFile, '-G'] : ['-G']
  appendSshTargetDestinationArgs(args, target, {
    resolvedConfig: selected,
    hostKeyPolicy: policy,
    aliasClaimedByConfig: policy.aliasClaimedByConfig
  })
  return {
    ...policy,
    refreshTrust: async (operation, file) => {
      const current = await policy.refreshTrust(operation, file)
      const signal = operation ? AbortSignal.any([operation, session]) : session
      const config = await resolveSelectedSshConfig(args, signal, sshPath)
      signal.throwIfAborted()
      if (!config || config.hostKeyAlias) {
        throw new Error(
          'Host key verification failed: SSH host key lookup changed or could not be verified. Reconnect to the host.'
        )
      }
      return current
    }
  }
}

/** One connect attempt: picks system SSH or ssh2 for the host, then walks the sign-in fallbacks. */
export async function dialSsh(host: SshDialHost, connectGeneration: number): Promise<void> {
  const { target, attempts, signIn, ssh2, systemSsh } = host
  const signal = signIn.restartPrompts()
  host.publishStatus('connecting')
  ssh2.beginAttempt()
  signIn.resetChallenge()

  const configFile = await sshConfigFileOverride()
  attempts.assertCurrent(connectGeneration)
  const resolved = await resolveWithSshG(target.configHost || target.label, {
    username: explicitSshUsername(target),
    configFile,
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
  // A later security-key fallback must not hide the first identity from binary selection.
  const postQuantumKeyType = await findPostQuantumIdentityKeyType(target, resolved, signal)
  const securityKeyHost = requiresSecurityKeyTransport
    ? target.configHost || target.host
    : undefined
  const identitySshPath = postQuantumKeyType
    ? await findSystemSshForKeyType(postQuantumKeyType, signal, securityKeyHost)
    : requiresSecurityKeyTransport
      ? await findSystemSshForSecurityKey({ host: securityKeyHost, signal })
      : null
  attempts.assertCurrent(connectGeneration)
  if (identitySshPath) {
    // Resolve the executable that will actually log in. Its site config can
    // change the socket's endpoint as well as the trust files. Only the
    // ssh2 handoff supplies a picker config override to the login.
    const aliasClaimedByConfig = systemSsh.aliasClaimedByConfig
    const handoff = postQuantumKeyType && !usesConfiguredSystemTransport
    const args = configFile && handoff ? ['-F', configFile, '-G'] : ['-G']
    appendSshTargetDestinationArgs(args, target, { aliasClaimedByConfig })
    const selected = await resolveSelectedSshConfig(args, signal, identitySshPath)
    attempts.assertCurrent(connectGeneration)
    // A native security-key login already uses this client's own trust policy.
    // Never infer its provider support from a different executable on PATH.
    if (!postQuantumKeyType) {
      await systemSsh.connect(connectGeneration, selected, false, identitySshPath)
      return
    }
    // Strict checking alone cannot constrain an undiscovered KnownHostsCommand.
    // Disabling it would also lose revocations, so require a known policy.
    if (!selected) {
      throw new Error(
        'Host key verification failed: could not resolve the selected SSH client configuration.'
      )
    }
    if (usesConfiguredSystemTransport) {
      await systemSsh.connect(connectGeneration, selected, false, identitySshPath)
      return
    }
    const ephemeral = hostKeyPolicyForOwner(target.owner).kind === 'ephemeral'
    const providerSupported =
      !!selected.knownHostsCommand || (await supportsKnownHostsCommand(identitySshPath, signal))
    attempts.assertCurrent(connectGeneration)
    const forwarding = await admittedForwarding(target, resolved, selected, identitySshPath, signal)
    attempts.assertCurrent(connectGeneration)
    const hostKeyPolicy = await pinSystemSshHostKey(
      { host: selected.hostname, port: selected.port },
      selected,
      identitySshPath,
      signal,
      {
        ...resolveEffectiveSshEndpoint(target, resolved),
        resolved,
        bindImplicitAlias: !providerSupported && !selected.hostKeyAlias,
        configFile,
        ephemeral
      }
    )
    attempts.assertCurrent(connectGeneration)
    const policy = preserveImplicitLookup(target, selected, identitySshPath, signal, {
      ...hostKeyPolicy,
      supportsKnownHostsCommand: providerSupported,
      ...forwarding,
      configFile,
      aliasClaimedByConfig
    })
    await systemSsh.connect(connectGeneration, selected, false, identitySshPath, policy)
    return
  }
  if (usesConfiguredSystemTransport || requiresSecurityKeyTransport) {
    await systemSsh.connect(connectGeneration, resolved)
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
