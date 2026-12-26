import { mkdtemp, rm } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { z } from 'zod'
import { AcpJsonRpcPeer } from '../../../acp/transport/acp-json-rpc-peer'
import { spawnManagedProviderTransport } from '../../../provider-process/managed-provider-process'
import { hostShellEnvironment } from '../../../runtime/agent-session/environment/structured-agent-shell-environment'
import { resolveCommandOnLocalPath } from '../../../command-path/command-path-resolver'
import { resolvePathEnvKey } from '../../../pty/environment/windows-path-segment-merge'
import { getManagedDataAccountService } from '../../../managed-data-accounts/service'
import { mistralVibeUsageUnavailable, parseMistralVibeUsage } from './mistral-vibe-usage-response'
import type { ProviderRateLimits } from '../../../../shared/agent-usage/rate-limits/rate-limit-types'

export function mistralVibeUsageAccountId(): string | null {
  return getManagedDataAccountService().list('mistral-vibe').activeAccountId
}

export async function fetchMistralVibeUsage(signal: AbortSignal): Promise<ProviderRateLimits> {
  const service = getManagedDataAccountService()
  const accountId = mistralVibeUsageAccountId()
  const env = { ...(await hostShellEnvironment()) }
  service.restoreOriginalEnvironment(env)
  if (accountId) {
    Object.assign(env, service.environmentForAccount('mistral-vibe', accountId))
  }
  const pathKey = resolvePathEnvKey(env, process.platform)
  env[pathKey] = [env[pathKey], env.UV_TOOL_BIN_DIR, join(homedir(), '.local', 'bin')]
    .filter(Boolean)
    .join(delimiter)
  const command = await resolveCommandOnLocalPath('vibe-app-server', {
    env,
    platform: process.platform
  })
  if (!command) {
    return mistralVibeUsageUnavailable(
      'Install Mistral Vibe 3.2.1 or later to read usage.',
      'cli-unavailable'
    )
  }
  signal.throwIfAborted()
  const cwd = await mkdtemp(join(tmpdir(), 'orca-vibe-usage-'))
  try {
    const managed = spawnManagedProviderTransport(
      { command, args: [], cwd },
      {
        site: 'mistral-vibe-usage',
        inheritedEnv: env,
        allowHost: false
      }
    )
    const peer = new AcpJsonRpcPeer(
      managed.child.stdout,
      managed.child.stdin,
      {},
      {
        requestTimeoutMs: 20_000,
        maxLineBytes: 512 * 1024
      }
    )
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(25_000)])
    const abort = (): void => peer.close(new Error('Mistral Vibe usage read cancelled'))
    deadline.addEventListener('abort', abort, { once: true })
    if (deadline.aborted) {
      abort()
    }
    try {
      await peer.request('initialize', {
        clientInfo: { name: 'orca-usage', version: '1.0.0', entrypoint: 'programmatic' }
      })
      await peer.notify('initialized', {})
      // An ephemeral session supplies account context without a model turn or saved conversation.
      const started = z
        .object({ state: z.object({ session: z.object({ id: z.string() }) }) })
        .parse(
          await peer.request('session/start', {
            kind: 'ephemeral',
            agentConfig: { cwd, headless: true, enabledTools: [] }
          })
        )
      const reading = parseMistralVibeUsage(
        await peer.request('account/read', { sessionId: started.state.session.id })
      )
      if (accountId !== mistralVibeUsageAccountId()) {
        return mistralVibeUsageUnavailable('Mistral Vibe account changed during refresh.')
      }
      return {
        ...reading,
        usageMetadata: {
          ...reading.usageMetadata,
          authProvenance: accountId ?? 'system',
          readingAccount: { accountId, runtime: 'host', wslDistro: null }
        }
      }
    } finally {
      deadline.removeEventListener('abort', abort)
      peer.close()
      await managed.close()
    }
  } catch {
    return {
      ...mistralVibeUsageUnavailable(
        'Could not read Mistral Vibe usage. Check your sign-in and retry.',
        'unknown'
      ),
      status: 'error'
    }
  } finally {
    await rm(cwd, { recursive: true, force: true })
  }
}
