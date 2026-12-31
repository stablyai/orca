import { PrioritySemaphore } from '#shared/concurrency/priority-semaphore'
import {
  isLegacyAgentSessionAccountHome,
  requireLegacyAgentSessionAccountHome
} from '#shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { AgentSessionSlashCommand } from '#shared/agent-session/agent-session-wire'
import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import { waitForPromiseWithSignal } from '#shared/concurrency/abort-signal-reason'
import type { LinkedSkills } from '../../../native-chat/native-chat-skill-roots'
import type { resolveCliCommand } from '#shared/shell/command-resolution/node-cli-command-resolution'
import type { AgentCliVersionReader } from '../../../agent-launch/preflight/agent-cli-version-probe'
import type { StructuredAgentCommandSettings } from '../../../native-chat/agent-launch/structured-agent-command-resolution'
import { runAgentModelCatalogSession } from '../../../native-chat/agent-model-catalog/agent-model-catalog-probe-runner'
import {
  AtRestCommandCatalog,
  type AtRestCommandScan
} from '../../../native-chat/agent-session-wire/options/at-rest-command-catalog'
import type { ProviderProcessLaunch } from '../../../provider-process/provider-process-launch'
import { supportsSupervisedProviderChildLocation } from '../../../provider-process/supervised-provider-child-location'
import {
  buildPiRpcLaunch,
  piRpcSessionlessEnvironment,
  piSessionlessToolLimit
} from '../launch/rpc-launch'
import { checkPiRpcVersion, resolvePiRpcInvocation } from '../launch/rpc-launch-resolution'
import {
  connectPiSessionlessProbe,
  type PiSessionlessProbeConnection
} from './rpc-model-catalog-probe'
import { readPiRpcCommands } from './rpc-options'

type PiAtRestCommandDeps = {
  resolveWorkspacePath: (workspaceId: string) => Promise<string>
  resolveEnvironment: () => Promise<NodeJS.ProcessEnv>
  refreshEnvironmentAfterMiss?: (askedAt: number) => Promise<void>
  resolveCommandSettings?: () => StructuredAgentCommandSettings
  resolveCommand?: typeof resolveCliCommand
  probeVersion?: AgentCliVersionReader
  connect?: (launch: ProviderProcessLaunch) => PiSessionlessProbeConnection
  resolveOwnSkills?: (record: AgentSessionRecord) => Promise<readonly string[]>
  resolveLinkedSkills?: (record: AgentSessionRecord) => Promise<LinkedSkills>
}

/** Covers invocation resolution and the probe itself. */
const SCAN_TIMEOUT_MS = 20_000
const PROBE_TIMEOUT_MS = 15_000

const PI_BUILTIN_MCP_COMMAND: AgentSessionSlashCommand = {
  name: 'mcp',
  kind: 'command',
  description: 'Manage MCP servers: sign in, reconnect, enable or disable, and change exposure'
}

/** Sessionless `get_commands` in the chat's own folder and account: Pi's saved project-trust
 *  decision picks what loads, the probe grants nothing, and no prompt or session is created. */
export class PiAtRestCommandCatalog extends AtRestCommandCatalog {
  private readonly drain: () => Promise<void>

  constructor(deps: PiAtRestCommandDeps) {
    const admission = new PrioritySemaphore(2)
    const lifetime = new AbortController()
    const completions = new Set<Promise<unknown>>()
    super({
      label: 'pi-commands',
      requireExplicitRead: true,
      scanTimeoutMs: SCAN_TIMEOUT_MS,
      missingWorkspaceIsFailure: true,
      resolveWorkspacePath: deps.resolveWorkspacePath,
      accepts: (record) =>
        record.provider === 'pi' &&
        supportsSupervisedProviderChildLocation(record.location) &&
        isLegacyAgentSessionAccountHome(record.accountHome),
      scan: (
        record,
        cwd,
        isCurrent,
        _generation,
        contextSignal,
        admitted,
        demand,
        _stale,
        _listedEarly,
        holdTimeout
      ) => {
        const signal = AbortSignal.any([lifetime.signal, contextSignal])
        const run = async (): Promise<AtRestCommandScan> => {
          signal.throwIfAborted()
          if (!demand.independent) {
            throw new Error('Pi command discovery requires an explicit read')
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
              deps.probeVersion
            )
            signal.throwIfAborted()
            if (version.status === 'tooOld') {
              throw new Error('Pi command discovery needs a newer pi')
            }
            if (!isCurrent()) {
              throw new Error('Pi command context retired')
            }
            admitted()
            const tools = piSessionlessToolLimit(version, prefixArgs)
            // Listed like the chat's launch, which also starts without a linked folder it can't prepare.
            const [ownSkills, linked] = await waitForPromiseWithSignal(
              Promise.all([
                deps.resolveOwnSkills?.(record),
                deps.resolveLinkedSkills?.(record).catch((error: unknown) => {
                  console.warn('[pi-commands] linked project skills could not be prepared:', error)
                  return undefined
                })
              ]),
              signal
            )
            const linkedRoot = linked?.projects.length ? linked.root : null
            const launch = buildPiRpcLaunch({
              command,
              prefixArgs,
              cwd,
              ...piRpcSessionlessEnvironment(env),
              fullAccess: true,
              tools,
              skillDirs: [...(ownSkills ?? []), ...(linkedRoot ? [linkedRoot.skillsRoot] : [])]
            })
            const result = await runAgentModelCatalogSession(
              () => {
                const connection = (deps.connect ?? connectPiSessionlessProbe)({
                  ...launch,
                  args: [...launch.args, '--no-session']
                })
                if (connection.pid === undefined && connection.spawned) {
                  holdTimeout?.(connection.spawned)
                }
                return connection
              },
              (connection) => readPiRpcCommands(connection),
              { label: 'pi-commands', signal, timeoutMs: PROBE_TIMEOUT_MS }
            )
            // --no-mcp also turns off Pi's built-in /mcp command, which the chat itself still has.
            if (tools === 'none' && !result.commands?.some(({ name }) => name === 'mcp')) {
              result.commands?.push(PI_BUILTIN_MCP_COMMAND)
            }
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
