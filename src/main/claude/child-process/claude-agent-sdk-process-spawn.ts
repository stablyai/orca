import { isAgentFullAccessBlocked } from '#shared/agent-launch/permissions/agent-full-access-policy'
import { withOrcaClaudeChatEntrypoint } from '#shared/agent-launch/startup/claude-chat-entrypoint'
import { awaitProviderChildSpawn, type ProviderChild } from '../../provider-process/provider-child'
import type { ProviderProcessSpawner } from '../../provider-process/provider-process-spawn'
import type {
  CanUseTool,
  McpServerConfig,
  OnElicitation,
  SpawnOptions as ClaudeAgentSdkSpawnOptions
} from '@anthropic-ai/claude-agent-sdk'
import { spawnProcess } from '@orca/process-host'
import {
  spawnManagedProviderProcess,
  type ManagedProviderProcess
} from '../../provider-process/managed-provider-process'
import { claudeChildClosePolicy, claudeChildCloseProven } from './claude-child-exit-proof-ladder'
import {
  launchRelayedProviderProcess,
  providerRelayRouteInstalled
} from '../../provider-relay/app-provider-relays'
import {
  directProviderSpawnAdmission,
  spawnWithProviderAdmission
} from '../../provider-relay/provider-relay-route'
import { CLAUDE_RELAY_WORK_MARKERS } from '../relay/claude-relay-markers'
import { claudeLaunchToolsKey, claudeRelayKeepFor } from '../relay/claude-relay-kept-mode'
import { ClaudeRelaySpawnStandIn } from '../relay/claude-relay-spawn-stand-in'
import { relayedClaudeChildTree } from '../relay/claude-relayed-child-tree'
import { claudeRelaySdkRecordTaking } from '../relay/claude-relay-sdk-record-taking'
import {
  createClaudeChildTreeReaper,
  type ClaudeChildTreeReaper
} from './claude-agent-sdk-exit-proof'
import {
  claudeAgentEndedCanUseTool,
  claudeAgentEndedOnElicitation
} from '../claude-agent-ended-abort'

export type ClaudeCodeProcessSpawn = {
  /** SDK spawn hook; Orca retains process ownership. */
  spawn: (options: ClaudeAgentSdkSpawnOptions) => ProviderChild
  readonly spawned: Promise<void>
  readonly child: ProviderChild | null
  readonly managed: ManagedProviderProcess | null
  /** Provider pid on POSIX; lease ownership also requires start time and spawn token. */
  readonly pid: number | undefined
  /** The spawn spec's verdict, so the close ladder never re-decides it. False until the SDK spawns. */
  readonly supervised: boolean
  /** Settles once `managed` exists; at once unless the launch goes through the terminal daemon. */
  readonly bound: Promise<void>
  /** The terminal daemon owns the agent (and reaps its group). */
  readonly relayed: boolean
  /** Orca handled a message the SDK yielded; a relay acks only what was handled. */
  handled: (message: Record<string, unknown>) => void
  /** Descendant evidence for the close ladder; the daemon's own exit proof when relayed. */
  treeReaper: (exited: () => boolean) => ClaudeChildTreeReaper
  /** The SDK's `canUseTool` option, whose aborts after this child's output ended say so. */
  agentEndedCanUseTool: (canUseTool: CanUseTool | undefined) => {
    canUseTool?: CanUseTool
  }
  /** The SDK's `onElicitation` option, marked the same way. */
  agentEndedOnElicitation: (onElicitation: OnElicitation | undefined) => {
    onElicitation?: OnElicitation
  }
}

function definedEnv(env: Record<string, string | undefined>): Record<string, string> {
  const next: Record<string, string> = {}
  for (const [key, value] of Object.entries(env)) {
    if (value !== undefined) {
      next[key] = value
    }
  }
  return next
}

/** Subscribes alongside the SDK's reader: an earlier listener would drain output it never sees. */
function observeStdoutWithReader(
  stdout: ProviderChild['stdout'],
  onStdout: (chunk: Buffer | string) => void
): void {
  const onSubscribe = (event: string | symbol): void => {
    if (event !== 'data' && event !== 'readable') {
      return
    }
    stdout.removeListener('newListener', onSubscribe)
    // Same tick as the reader, so no chunk can be emitted to one and not the other.
    stdout.on('data', onStdout)
  }
  stdout.on('newListener', onSubscribe)
}

// Orca owns the child for PID-based exit proof and Windows .cmd quoting.
// POSIX owner watchers stop Claude if Orca dies; Windows spawns Claude directly.
export function createClaudeCodeProcessSpawn(
  spawnImpl: ProviderProcessSpawner = spawnProcess,
  platform: NodeJS.Platform = process.platform,
  launch?: {
    pathToClaudeCodeExecutable: string
    prefixArgs?: readonly string[]
    optInOwnPermission?: boolean
    /** The chat whose agent should run under the terminal daemon, so it outlives a restart. */
    relayChatKey?: string
    /** Its MCP servers and per-task stop declaration, noted on the relay so a reattach knows them. */
    options?: {
      mcpServers?: Readonly<Record<string, McpServerConfig>>
      perTaskStopAffordance?: boolean
    }
  },
  onStdout?: (chunk: Buffer | string) => void
): ClaudeCodeProcessSpawn {
  const relayChatKey = launch?.relayChatKey
  let managed: ManagedProviderProcess | null = null
  let relayed = false
  let taking: ReturnType<typeof claudeRelaySdkRecordTaking> | null = null
  let bound: Promise<void> = Promise.resolve()
  return {
    spawn: (options) => {
      const args = [...options.args]
      // The SDK runs script programs through a runtime, keeping the script at argv[0].
      const script = launch && /\.(?:js|mjs|ts|tsx|jsx)$/.test(launch.pathToClaudeCodeExecutable)
      args.splice(script ? 1 : 0, 0, ...(launch?.prefixArgs ?? []))
      const processLaunch = {
        command: options.command,
        args,
        ...(options.cwd === undefined ? {} : { cwd: options.cwd })
      }
      const inheritedEnv = withOrcaClaudeChatEntrypoint(definedEnv(options.env), platform)
      // SDK abort would kill the child outside Orca's ladder, losing observed exit proof.
      const assertBeforeSpawn = () => {
        if (!isAgentFullAccessBlocked()) {
          return
        }
        const mode = args.findLastIndex(
          (arg) => arg === '--permission-mode' || arg.startsWith('--permission-mode=')
        )
        const selected =
          args[mode] === '--permission-mode' ? args[mode + 1] : args[mode]?.split('=')[1]
        if (
          args.some((arg) => /^--dangerously-skip-permissions(?:=|$)/.test(arg)) ||
          (launch?.optInOwnPermission && selected !== 'default')
        ) {
          throw new Error('Full access is blocked by your team.')
        }
      }
      const direct = (): ManagedProviderProcess => {
        assertBeforeSpawn()
        return spawnManagedProviderProcess(processLaunch, {
          spawnImpl,
          platform,
          inheritedEnv,
          site: 'claude-stream-json-teardown',
          policy: (supervised) => claudeChildClosePolicy(supervised, platform),
          acceptClose: claudeChildCloseProven
        })
      }
      const tryRelay = relayChatKey !== undefined && providerRelayRouteInstalled()
      if (!tryRelay && !directProviderSpawnAdmission()) {
        managed = direct()
        if (onStdout) {
          observeStdoutWithReader(managed.child.stdout, onStdout)
        }
        // The SDK drains stderr only for its own local spawn; the managed process drains it here.
        return managed.child
      }
      // The SDK spawns synchronously; the daemon answers later, so its input waits in the stand-in.
      const standIn = new ClaudeRelaySpawnStandIn()
      if (onStdout) {
        observeStdoutWithReader(standIn.stdout, onStdout)
      }
      bound = (async () => {
        // A key that can't be made leaves the note without one: a later reattach starts afresh.
        const kept = tryRelay
          ? await launchRelayedProviderProcess(processLaunch, {
              chatKey: relayChatKey,
              assertBeforeSpawn,
              markers: CLAUDE_RELAY_WORK_MARKERS,
              keep: claudeRelayKeepFor(
                args,
                await claudeLaunchToolsKey(launch?.options?.mcpServers).catch(() => ''),
                launch?.options?.perTaskStopAffordance
              ),
              inheritedEnv,
              only: 'spawn',
              exclusive: true
            })
          : null
        relayed = kept !== null
        const admit = directProviderSpawnAdmission()
        managed =
          kept?.managed ?? (admit ? await spawnWithProviderAdmission(admit, direct) : direct())
        if (kept) {
          taking = claudeRelaySdkRecordTaking(kept.child.stdout.relayRecords)
          // Same tick as the SDK's reader, so the tap sees every line it reads.
          if (standIn.stdout.listenerCount('data') + standIn.stdout.listenerCount('readable') > 0) {
            standIn.stdout.on('data', taking.observe)
          } else {
            observeStdoutWithReader(standIn.stdout, taking.observe)
          }
        }
        standIn.bind(managed.child)
      })().catch((error: unknown) => {
        const failure = error instanceof Error ? error : new Error(String(error))
        standIn.fail(failure)
        throw failure
      })
      return standIn
    },
    get spawned() {
      return bound.then(
        () => (managed ? awaitProviderChildSpawn(managed.child) : undefined),
        () => {}
      )
    },
    get child() {
      return managed?.child ?? null
    },
    get managed() {
      return managed
    },
    get pid() {
      return managed?.child.pid
    },
    get supervised() {
      return managed?.supervised ?? false
    },
    get bound() {
      return bound
    },
    get relayed() {
      return relayed
    },
    handled: (message) => taking?.handled(message),
    agentEndedCanUseTool: (canUseTool) => claudeAgentEndedCanUseTool(canUseTool, () => managed),
    agentEndedOnElicitation: (onElicitation) =>
      claudeAgentEndedOnElicitation(onElicitation, () => managed),
    treeReaper: (exited) => {
      if (relayed || !managed) {
        return relayedClaudeChildTree(exited)
      }
      return createClaudeChildTreeReaper(managed.child, {
        site: 'claude-structured-child-close',
        exited,
        supervised: managed.supervised
      })
    }
  }
}
