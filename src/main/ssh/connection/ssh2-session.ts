import type { ChildProcess } from 'node:child_process'
import type { Client as SshClient, ConnectConfig } from 'ssh2'
import type { SshTarget } from '#shared/remote-runtime/ssh/ssh-types'
import { runSsh2Handshake } from '../authentication/ssh2-handshake'
import { recordSshCredentialDeclined } from '../authentication/ssh-credential-decline'
import type { SshSignIn } from '../authentication/ssh-sign-in'
import type { SshResolvedConfig } from '../config/ssh-g-config-resolution'
import {
  installSsh2HostKeyVerification,
  readHostKeyTrustSources,
  type HostKeyTrustSources
} from '../host-keys/ssh2-host-key-verification'
import {
  spawnProxyCommand,
  type resolveEffectiveProxy
} from '../system-transport/ssh-proxy-command'
import { SILENT_SSH_ASKPASS_ENV } from '../system-transport/system-ssh-args'
import type { SshConnectAttempts } from './ssh-connect-attempts'

type EffectiveProxy = ReturnType<typeof resolveEffectiveProxy>

type Ssh2SessionHost = {
  target: SshTarget
  attempts: Pick<SshConnectAttempts, 'isDisposed' | 'isCurrent' | 'isNewest' | 'assertCurrent'>
  signIn: Pick<
    SshSignIn,
    | 'mayAsk'
    | 'isChallengeCancelled'
    | 'dropUnprovenPassword'
    | 'adoptUnprovenPassword'
    | 'answerKeyboardInteractive'
    | 'awaitAgentSignature'
  >
  onConnected: () => void
  /** The live client went away without being asked to. */
  onDropped: () => void
}

/** The connection as run by the ssh2 library: its client, proxy process and host-key evidence. */
export class Ssh2Session {
  private liveClient: SshClient | null = null
  private proxyProcess: ChildProcess | null = null
  private readonly pendingClients = new Set<SshClient>()
  private attemptConfig: SshResolvedConfig | null = null
  private agentForwarded = false
  private fingerprint: string | undefined
  /** Read trust sources once per connect generation, not each credential rung. Generation keys prevent superseded attempts sharing evidence with replacements. */
  private trustSources: { generation: number; sources: Promise<HostKeyTrustSources> } | null = null
  /** Generation whose ssh2 attempt found an Orca-stored key for this endpoint. */
  private orcaStorePinnedGeneration: number | null = null

  constructor(private readonly host: Ssh2SessionHost) {}

  get client(): SshClient | null {
    return this.liveClient
  }

  /** The `ssh -G` answer of the newest attempt. */
  get resolvedConfig(): SshResolvedConfig | null {
    return this.attemptConfig
  }

  get forwardsAgent(): boolean {
    return this.agentForwarded
  }

  get hostKeyFingerprint(): string | undefined {
    return this.fingerprint
  }

  isPinnedByOrcaHostKeyStore(connectGeneration: number): boolean {
    return this.orcaStorePinnedGeneration === connectGeneration
  }

  beginAttempt(): void {
    this.killProxy()
    this.agentForwarded = false
  }

  useResolvedConfig(resolved: SshResolvedConfig | null): void {
    this.attemptConfig = resolved
  }

  /** ssh2 needs a resolved ProxyCommand/ProxyJump spawned as config.sock. */
  spawnProxy(config: ConnectConfig, proxy: NonNullable<EffectiveProxy>): void {
    const spawned = spawnProxyCommand(
      proxy,
      config.host!,
      config.port!,
      config.username!,
      this.host.signIn.mayAsk ? undefined : SILENT_SSH_ASKPASS_ENV
    )
    this.proxyProcess = spawned.process
    config.sock = spawned.sock
  }

  // ssh2 may destroy proxy sockets on auth failure; retry with a new process/stream.
  respawnProxy(config: ConnectConfig, proxy: EffectiveProxy, connectGeneration: number): void {
    if (!proxy) {
      return
    }
    // Only the current attempt may kill its proxy process.
    this.host.attempts.assertCurrent(connectGeneration)
    this.proxyProcess?.kill()
    this.spawnProxy(config, proxy)
  }

  killProxy(): void {
    this.proxyProcess?.kill()
    this.proxyProcess = null
  }

  async connect(config: ConnectConfig, connectGeneration: number): Promise<void> {
    const { target, attempts, signIn } = this.host
    const hostKeyResolved = this.attemptConfig
    const isCurrentAttempt = (): boolean => attempts.isCurrent(connectGeneration)
    const verdict = await installSsh2HostKeyVerification(config, {
      target,
      hostKeyResolved,
      loadTrustSources: (sshGSuppressedSiteConfig) =>
        this.loadTrustSources(connectGeneration, hostKeyResolved, sshGSuppressedSiteConfig),
      isCurrentAttempt,
      onAcceptedFingerprint: (fingerprint) => {
        this.fingerprint = fingerprint
      }
    })
    if (verdict.pinnedByOrcaStore && isCurrentAttempt()) {
      this.orcaStorePinnedGeneration = connectGeneration
    }
    if (isCurrentAttempt()) {
      // The handshake that asked for it failed, so the host never accepted it.
      signIn.dropUnprovenPassword()
    }
    return runSsh2Handshake(config, {
      label: target.label,
      pendingClients: this.pendingClients,
      isCurrentAttempt,
      isNewestGeneration: () => attempts.isNewest(connectGeneration),
      isDisposed: () => attempts.isDisposed,
      isKeyboardInteractiveCancelled: () => signIn.isChallengeCancelled,
      answerKeyboardInteractive: (hostDetail, name, instructions, prompts, onPromptStart) =>
        signIn.answerKeyboardInteractive(
          hostDetail,
          name,
          instructions,
          prompts,
          connectGeneration,
          onPromptStart
        ),
      awaitAgentSignature: (onAbandoned) => signIn.awaitAgentSignature(onAbandoned),
      // Like an unanswered Orca prompt: background connects stay out until the user connects.
      onAgentSignatureUnanswered: () => {
        if (signIn.mayAsk) {
          recordSshCredentialDeclined(target.id)
        }
      },
      hostKeyRejection: () => verdict.rejection,
      adoptClient: (client) => {
        this.liveClient = client
        this.agentForwarded = Boolean(config.agentForward)
        this.proxyProcess = null
        this.watchForDrop(client)
      },
      onConnected: () => {
        signIn.adoptUnprovenPassword()
        this.host.onConnected()
      }
    })
  }

  /** System SSH is the transport now; the client is dropped without being closed. */
  standDown(): void {
    this.liveClient = null
    this.killProxy()
  }

  destroyClient(): void {
    const client = this.liveClient
    this.liveClient = null
    try {
      client?.destroy()
    } catch {
      /* best-effort socket teardown */
    }
  }

  /** Abandons handshakes still in flight, and their proxy. */
  abandonHandshakes(): void {
    for (const client of this.pendingClients) {
      try {
        // Call destroy() directly: ssh2's destroy() checks socket.writable and becomes a no-op after end().
        client.destroy()
      } catch {
        // The startup socket may already be closing.
      }
    }
    this.pendingClients.clear()
    this.killProxy()
  }

  /** Reads known_hosts, our store and the site policy once per connect attempt. */
  private loadTrustSources(
    connectGeneration: number,
    hostKeyResolved: SshResolvedConfig | null,
    sshGSuppressedSiteConfig: boolean
  ): Promise<HostKeyTrustSources> {
    if (this.trustSources?.generation === connectGeneration) {
      return this.trustSources.sources
    }
    const sources = readHostKeyTrustSources(hostKeyResolved, sshGSuppressedSiteConfig)
    this.trustSources = { generation: connectGeneration, sources }
    return sources
  }

  // Late old-client events must not clear a successful reconnect.
  private watchForDrop(client: SshClient): void {
    const isLive = (): boolean => !this.host.attempts.isDisposed && this.liveClient === client
    const onDrop = (): void => {
      if (!isLive()) {
        return
      }
      this.liveClient = null
      this.host.onDropped()
    }
    client.on('end', onDrop)
    client.on('close', onDrop)
    client.on('error', (err) => {
      if (!isLive()) {
        return
      }
      console.warn(`[ssh] Connection error for ${this.host.target.label}: ${err.message}`)
      this.destroyClient()
      this.host.onDropped()
    })
  }
}
