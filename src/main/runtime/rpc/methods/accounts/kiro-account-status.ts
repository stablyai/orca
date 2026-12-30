import { homedir } from 'node:os'
import { isAbsolute } from 'node:path'
import { runProcess } from '@orca/process-host'
import type { KiroAccountStatus } from '#shared/agent-accounts/kiro-account-status'
import { processEnvWithoutAgentSession } from '#shared/agent-launch/startup/parent-agent-session-env'
import { resolveAcpLaunchInvocation } from '../../../../acp/launch/acp-structured-launch-resolution'
import { KIRO_LAUNCH_SPEC } from '../../../../kiro/kiro-acp-launch-spec'
import { KIRO_WHOAMI_ARGS, parseKiroWhoami } from '../../../../kiro/kiro-whoami'
import { isAgentSessionPreSpawnError } from '../../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
import { resolveProviderChildEnv } from '../../../../provider-process/provider-process-launch'
import { STRUCTURED_CHILD_ENV_TO_DELETE } from '../../../agent-session/environment/structured-session-child-env'
import { structuredAgentHostLaunchSources } from '../../../agent-session/launch/structured-agent-launch-support'

const WHOAMI_TIMEOUT_MS = 15_000
const WHOAMI_MAX_OUTPUT_BYTES = 64 * 1024

/** Reads the sign-in of the kiro-cli and KIRO_HOME that new Kiro chats on this host launch with. */
export async function readKiroAccountStatus(
  runtime: Parameters<typeof structuredAgentHostLaunchSources>[1],
  signal?: AbortSignal
): Promise<KiroAccountStatus> {
  const release = new AbortController()
  try {
    const sources = await structuredAgentHostLaunchSources('kiro', runtime, release.signal)
    const invocation = await resolveAcpLaunchInvocation(KIRO_LAUNCH_SPEC, sources.accountHome, {
      resolveEnvironment: () => sources.resolveEnv(),
      refreshEnvironmentAfterMiss: sources.refreshEnvironmentAfterMiss,
      resolveCommandSettings: () => sources.commandSettings,
      dataDirectory: sources.dataDirectory,
      operation: { signal }
    }).catch((error: unknown) => {
      if (isAgentSessionPreSpawnError(error) && error.reason === 'cliMissing') {
        return null
      }
      throw error
    })
    if (!invocation || !isAbsolute(invocation.command)) {
      return { state: 'notInstalled' }
    }
    const result = await runProcess({
      program: invocation.command,
      args: [...invocation.prefixArgs, ...KIRO_WHOAMI_ARGS],
      cwd: homedir(),
      env: resolveProviderChildEnv(
        {
          env: invocation.env,
          envToDelete: [...invocation.envToDelete, ...STRUCTURED_CHILD_ENV_TO_DELETE]
        },
        processEnvWithoutAgentSession()
      ),
      signal,
      timeoutMs: WHOAMI_TIMEOUT_MS,
      maxOutputBytes: WHOAMI_MAX_OUTPUT_BYTES,
      killOnOutputLimit: true,
      terminationBarrier: true
    })
    signal?.throwIfAborted()
    if (result.timedOut) {
      throw new Error('kiro-cli whoami timed out.')
    }
    // Signed out, kiro-cli exits 1 after printing its answer.
    const whoami = result.outputTruncated ? null : parseKiroWhoami(result.stdout)
    if (!whoami) {
      const said = result.stderr.trim().replace(/\s+/g, ' ').slice(0, 200)
      throw new Error(
        said || `kiro-cli whoami exited with ${result.code ?? result.signal} and no account.`
      )
    }
    if (!whoami.signedIn) {
      return {
        state: 'signedOut',
        signInEnv: KIRO_LAUNCH_SPEC.account.environment(sources.accountHome, {}),
        program: invocation.command,
        prefixArgs: [...invocation.prefixArgs]
      }
    }
    return { state: 'signedIn', email: whoami.email, loginMethod: whoami.loginMethod }
  } finally {
    release.abort()
  }
}
