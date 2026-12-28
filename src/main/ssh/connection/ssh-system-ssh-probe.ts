import { StringDecoder } from 'node:string_decoder'
import type { ClientChannel } from 'ssh2'
import type { SshTarget } from '../../../shared/remote-runtime/ssh/ssh-types'
import { isOpenSshConfigBackedTarget } from '../system-transport/system-ssh-args'
import type { SshResolvedConfig } from '../config/ssh-g-config-resolution'
import { createCancelledConnectAttemptError } from './reconnect/ssh-connect-attempt-cancellation'
import { CONNECT_TIMEOUT_MS, SSH_CREDENTIAL_TIMEOUT_MS } from './ssh-connection-timing'

const SYSTEM_SSH_INTERACTIVE_PROBE_TIMEOUT_MS = SSH_CREDENTIAL_TIMEOUT_MS + 5_000

export function cloneResolvedConfig(config: SshResolvedConfig | null): SshResolvedConfig | null {
  if (!config) {
    return null
  }
  // Clone array fields separately so one connection cannot mutate another's consulted-source list.
  return {
    ...config,
    identityFile: [...config.identityFile],
    userKnownHostsFiles: [...config.userKnownHostsFiles],
    globalKnownHostsFiles: [...config.globalKnownHostsFiles]
  }
}

function isGitHubRestrictedShellProbeSuccess(
  target: SshTarget,
  resolvedConfig: SshResolvedConfig | null,
  code: number | null,
  stderr: string
): boolean {
  if (code !== 1) {
    return false
  }

  const effectiveUser = (
    isOpenSshConfigBackedTarget(target) && resolvedConfig
      ? resolvedConfig.user?.trim() || target.username?.trim()
      : target.username?.trim() || resolvedConfig?.user?.trim()
  )?.toLowerCase()
  if (effectiveUser !== 'git') {
    return false
  }

  // GitHub appends git:// advisory lines after the invalid-command line (issue #6988), so match the first line only.
  const firstLine = stderr.split('\n', 1)[0]?.trim()
  if (firstLine !== 'Invalid command: echo ORCA-SYSTEM-SSH-OK') {
    return false
  }

  const resolvedHost = resolvedConfig?.hostname?.trim()
  const hostCandidates = resolvedHost ? [resolvedHost] : [target.host, target.configHost]

  return hostCandidates.some((host) => {
    const normalizedHost = host?.trim().toLowerCase()
    return normalizedHost === 'github.com' || normalizedHost === 'ssh.github.com'
  })
}

/** What the probe reads from its connection; getters so each read sees the live attempt. */
type SystemSshProbeHost = {
  target: SshTarget
  resolvedConfig: () => SshResolvedConfig | null
  isCurrentAttempt: () => boolean
  /** Runs before the probe resolves, so the connection is published as connected first. */
  onConnected: () => void
  compareLogin?: (fingerprint: string, saved: boolean) => void
  untrackChannel: (channel: ClientChannel) => void
  /** Receives a callback that extends the probe deadline while the user answers an askpass prompt or FIDO2 touch. */
  bindExtendTimeout?: (extend: () => void) => void
  /** Reports explicit user cancellation of a system-SSH credential prompt. */
  wasCancelled?: () => boolean
}

/** Only compare an unambiguous exchange before login. A proxy can contribute
 * its own diagnostics, and a banner or remote stderr can follow NEWKEYS.
 * This never grants trust. Reuse still requires the exact native file entry. */
function initialExchangeKey(stderr: string): { key: string; saved: boolean } | undefined {
  const exchange = 'debug1: SSH2_MSG_NEWKEYS sent'
  const saved = 'Warning: Permanently added '
  const known = /^debug1: Host '.+' is known and matches the .* (?:host key|certificate)\.$/
  const [host, write, sent, extra] = stderr
    .split(/\r?\n/)
    .filter(
      (line) =>
        line === exchange ||
        line.startsWith(saved) ||
        known.test(line) ||
        /^debug1: Server host (?:key|certificate): /.test(line)
    )
  if (extra || sent !== exchange || !write || (!write.startsWith(saved) && !known.test(write))) {
    return undefined
  }
  const key = host?.startsWith('debug1: Server host certificate: ')
    ? 'certificate'
    : /^debug1: Server host key: \S+ (SHA256:[A-Za-z0-9+/]{43})$/.exec(host ?? '')?.[1]
  return key ? { key, saved: write.startsWith(saved) } : undefined
}

/** Settles once the probe channel proves the system ssh binary reached the host. */
export function waitForSystemSshProbe(
  channel: ClientChannel,
  host: SystemSshProbeHost
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    let stdout = ''
    let stderr = ''
    const stderrDecoder = new StringDecoder('utf8')
    let settled = false
    let timeout: ReturnType<typeof setTimeout> | null = null
    const clearProbeTimeout = (): void => {
      if (timeout) {
        clearTimeout(timeout)
        timeout = null
      }
    }
    const rearmProbeTimeout = (timeoutMs: number): void => {
      if (settled) {
        return
      }
      clearProbeTimeout()
      timeout = setTimeout(() => {
        settle(() => {
          channel.close()
          reject(new Error('System SSH connection timed out'))
        })
      }, timeoutMs)
    }
    const cleanup = (): void => {
      clearProbeTimeout()
      channel.off('data', onStdoutData)
      channel.stderr.off('data', onStderrData)
      channel.off('error', onError)
      channel.off('close', onClose)
      host.untrackChannel(channel)
    }
    const settle = (callback: () => void): void => {
      if (settled) {
        return
      }
      settled = true
      cleanup()
      callback()
    }
    const onStdoutData = (data: Buffer): void => {
      stdout += data.toString('utf-8')
    }
    const onStderrData = (data: Buffer): void => {
      stderr += stderrDecoder.write(data)
    }
    const onError = (err: Error): void => {
      settle(() => reject(err))
    }
    const onClose = (code: number | null): void => {
      stderr += stderrDecoder.end()
      settle(() => {
        if (!host.isCurrentAttempt()) {
          reject(createCancelledConnectAttemptError())
          return
        }
        const exchange = host.compareLogin && initialExchangeKey(stderr)
        if (host.compareLogin) {
          // Keep the optional probe diagnostics out of user-facing errors.
          stderr = stderr.replace(/^debug\d+: .*\r?\n?/gm, '')
        }
        if (
          (code === 0 && stdout.includes('ORCA-SYSTEM-SSH-OK')) ||
          isGitHubRestrictedShellProbeSuccess(host.target, host.resolvedConfig(), code, stderr)
        ) {
          if (exchange) {
            host.compareLogin?.(exchange.key, exchange.saved)
          }
          host.onConnected()
          resolve()
          return
        }
        if (host.wasCancelled?.()) {
          reject(
            Object.assign(new Error(`SSH authentication cancelled for ${host.target.label}`), {
              level: 'client-authentication'
            })
          )
          return
        }
        reject(
          new Error(
            `System SSH probe failed${code != null ? ` (exit ${code})` : ''}.${stderr ? ` stderr: ${stderr.trim()}` : ''}`
          )
        )
      })
    }
    rearmProbeTimeout(CONNECT_TIMEOUT_MS)
    host.bindExtendTimeout?.(() => rearmProbeTimeout(SYSTEM_SSH_INTERACTIVE_PROBE_TIMEOUT_MS))

    channel.on('data', onStdoutData)
    channel.stderr.on('data', onStderrData)
    channel.on('error', onError)
    channel.on('close', onClose)
  })
}
