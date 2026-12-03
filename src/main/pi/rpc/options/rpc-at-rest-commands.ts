import { PrioritySemaphore } from '../../../../shared/concurrency/priority-semaphore'
import {
  isLegacyAgentSessionAccountHome,
  requireLegacyAgentSessionAccountHome
} from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { resolveCliCommand } from '../../../../shared/shell/command-resolution/node-cli-command-resolution'
import type { AgentCliVersionReader } from '../../../agent-launch/preflight/agent-cli-version-probe'
import type { StructuredAgentCommandSettings } from '../../../native-chat/agent-launch/structured-agent-command-resolution'
import { runAgentModelCatalogSession } from '../../../native-chat/agent-model-catalog/agent-model-catalog-probe-runner'
import {
  AtRestCommandCatalog,
  type AtRestCommandScan
} from '../../../native-chat/agent-session-wire/options/at-rest-command-catalog'
import type { AtRestCommandDemand } from '../../../native-chat/agent-session-wire/options/at-rest-command-demand'
import type { ProviderProcessLaunch } from '../../../provider-process/provider-process-launch'
import { supportsSupervisedProviderChildLocation } from '../../../provider-process/supervised-provider-child-location'
import { buildPiRpcLaunch, piRpcSessionlessEnvironment } from '../launch/rpc-launch'
import { checkPiRpcVersion, resolvePiRpcInvocation } from '../launch/rpc-launch-resolution'
import {
  connectPiSessionlessProbe,
  type PiSessionlessProbeConnection
} from './rpc-model-catalog-probe'
import { readPiRpcCommands } from './rpc-options'
import { PI_RPC_FAMILY_PI, type PiRpcFamily } from '../pi-rpc-family'

export type PiAtRestCommandDeps = {
  family?: PiRpcFamily
  resolveWorkspacePath: (workspaceId: string) => Promise<string>
  resolveEnvironment: () => Promise<NodeJS.ProcessEnv>
  refreshEnvironmentAfterMiss?: (askedAt: number) => Promise<void>
  resolveCommandSettings?: () => StructuredAgentCommandSettings
  resolveCommand?: typeof resolveCliCommand
  probeVersion?: AgentCliVersionReader
  connect?: (launch: ProviderProcessLaunch) => PiSessionlessProbeConnection
}

/** Covers the demand wait and the probe itself; an unread chat stops waiting here. */
const SCAN_TIMEOUT_MS = 20_000
const PROBE_TIMEOUT_MS = 15_000

/** Starting Pi runs trusted-workspace extension hooks, so only an explicit read may start one. */
function waitForExplicitRead(demand: AtRestCommandDemand, signal: AbortSignal): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const stop = demand.onRequest(() => {
      cleanup()
      resolve()
    })
    const onAbort = (): void => {
      cleanup()
      reject(
        signal.reason instanceof Error ? signal.reason : new Error('Command discovery stopped')
      )
    }
    const cleanup = (): void => {
      stop()
      signal.removeEventListener('abort', onAbort)
    }
    signal.addEventListener('abort', onAbort, { once: true })
    if (demand.independent) {
      cleanup()
      resolve()
    }
  })
}

/** Sessionless `get_commands` in the chat's own folder and account: Pi's saved project-trust
 *  decision picks what loads, the probe grants nothing, and no prompt or session is created. */
export class PiAtRestCommandCatalog extends AtRestCommandCatalog {
  private readonly drain: () => Promise<void>

  constructor(deps: PiAtRestCommandDeps) {
    const family = deps.family ?? PI_RPC_FAMILY_PI
    const admission = new PrioritySemaphore(2)
    const lifetime = new AbortController()
    const completions = new Set<Promise<unknown>>()
    super({
      label: `${family.agent}-commands`,
      scanTimeoutMs: SCAN_TIMEOUT_MS,
      missingWorkspaceIsFailure: true,
      resolveWorkspacePath: deps.resolveWorkspacePath,
      accepts: (record) =>
        record.provider === family.agent &&
        supportsSupervisedProviderChildLocation(record.location) &&
        isLegacyAgentSessionAccountHome(record.accountHome),
      scan: (record, cwd, isCurrent, _generation, contextSignal, admitted, demand) => {
        const signal = AbortSignal.any([lifetime.signal, contextSignal])
        const run = async (): Promise<AtRestCommandScan> => {
          if (!demand.independent) {
            await waitForExplicitRead(demand, signal)
          }
          if (!isCurrent()) {
            throw new Error('Pi command context retired')
          }
          const release = await admission.acquire(0, signal)
          try {
            const accountDir = requireLegacyAgentSessionAccountHome(record.accountHome).path
            const { env, command, prefixArgs } = await resolvePiRpcInvocation({
              accountDir,
              resolveEnvironment: deps.resolveEnvironment,
              ...(deps.resolveCommandSettings
                ? { commandSettings: deps.resolveCommandSettings() }
                : {}),
              ...(deps.resolveCommand ? { resolveCommand: deps.resolveCommand } : {}),
              ...(deps.refreshEnvironmentAfterMiss
                ? { refreshEnvironmentAfterMiss: deps.refreshEnvironmentAfterMiss }
                : {}),
              resolveWorkingDirectory: () => cwd
            })
            signal.throwIfAborted()
            const version = await checkPiRpcVersion(
              { command, prefixArgs, cwd, env },
              deps.probeVersion,
              family.minimumVersions
            )
            signal.throwIfAborted()
            if (version.status === 'tooOld') {
              throw new Error('Pi command discovery needs a newer pi')
            }
            if (!isCurrent()) {
              throw new Error('Pi command context retired')
            }
            admitted()
            const launch = buildPiRpcLaunch({
              command,
              prefixArgs,
              cwd,
              ...piRpcSessionlessEnvironment(env),
              fullAccess: true,
              family
            })
            const result = await runAgentModelCatalogSession(
              () =>
                (deps.connect ?? connectPiSessionlessProbe)({
                  ...launch,
                  args: [...launch.args, '--no-session']
                }),
              (connection) => readPiRpcCommands(connection, family.commandsRequest),
              { label: `${family.agent}-commands`, signal, timeoutMs: PROBE_TIMEOUT_MS }
            )
            return { commands: result.commands, fromAgent: true }
          } finally {
            release()
          }
        }
        const completion = run().finally(() => completions.delete(completion))
        completions.add(completion)
        return completion
      }
    })
    const disposeCatalog = this.dispose
    this.dispose = () => {
      lifetime.abort(new Error('Pi command discovery stopped'))
      disposeCatalog()
    }
    this.drain = async () => {
      while (completions.size) {
        await Promise.allSettled(completions)
      }
    }
  }

  async closeAll(): Promise<void> {
    this.dispose()
    await this.drain()
  }
}
