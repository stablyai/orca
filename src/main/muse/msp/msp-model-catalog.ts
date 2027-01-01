// Sessionless MSP model catalog probe and at-rest slash-command / skill discovery for Muse.

import { homedir } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { PrioritySemaphore } from '#shared/concurrency/priority-semaphore'
import { waitForPromiseWithSignal } from '#shared/concurrency/abort-signal-reason'
import type { AgentSessionSlashCommand } from '#shared/agent-session/agent-session-wire'
import {
  isLegacyAgentSessionAccountHome,
  requireLegacyAgentSessionAccountHome
} from '#shared/agent-session/lifecycle/accounts/agent-session-account-home'
import {
  assertStructuredAgentResolutionCurrent,
  type StructuredAgentCommandSettings,
  type StructuredAgentResolutionOperation
} from '../../native-chat/agent-launch/structured-agent-command-resolution'
import type {
  AgentModelCatalogLookup,
  AgentModelCatalogProbe,
  AgentModelCatalogProgress,
  CatalogEnvironmentStatus
} from '../../native-chat/agent-model-catalog/agent-model-catalog-discovery'
import type { AgentModelCatalogSuccess } from '../../native-chat/agent-model-catalog/agent-model-catalog-entry'
import { agentModelCatalogInputStamp } from '../../native-chat/agent-model-catalog/agent-model-catalog-input-stamp'
import { AgentModelCatalogUnavailableError } from '../../native-chat/agent-model-catalog/agent-model-catalog-unavailable'
import {
  AtRestCommandCatalog,
  type AtRestCommandScan
} from '../../native-chat/agent-session-wire/options/at-rest-command-catalog'
import { supportsSupervisedProviderChildLocation } from '../../provider-process/supervised-provider-child-location'
import type { SpawnTrackedTarget } from '../../provider-process/provider-child'
import type { ProviderProcessLaunch } from '../../provider-process/provider-process-launch'
import { StdioMspConnection, type MspConnection } from './msp-connection'
import { checkMuseMspVersion, resolveMuseMspInvocation } from './msp-launch'
import { parseMuseModelCatalog } from './msp-options'
import { isMspAuthError } from './msp-protocol'

const PROBE_TIMEOUT_MS = 15_000
const SCAN_TIMEOUT_MS = 20_000

const skillCatalogEntrySchema = lazyZodSchema(() =>
  z.looseObject({
    selector: z.string(),
    displayName: z.string().optional(),
    title: z.string().optional(),
    description: z.string().optional(),
    argumentHint: z.string().optional(),
    source: z.string().optional()
  })
)

const skillListResultSchema = lazyZodSchema(() =>
  z.looseObject({
    skills: z.array(skillCatalogEntrySchema).default([])
  })
)

const MUSE_BUILTIN_COMMANDS: readonly AgentSessionSlashCommand[] = [
  {
    name: 'compact',
    kind: 'command',
    description: 'Compact conversation history to free up context window'
  },
  {
    name: 'mcp',
    kind: 'command',
    description: 'Manage MCP servers: sign in, reconnect, and inspect status'
  }
]

export class MuseMspSessionSkillCatalog {
  commands: AgentSessionSlashCommand[] | undefined
  closed = false
  private firstWait: PromiseWithResolvers<void> | null = null
  private seq = 0
  private appliedSeq = 0
  constructor(
    private readonly connection: MspConnection,
    private readonly sessionId: () => string | null,
    private readonly workspaceRoot: string
  ) {}
  has = (selector: string): boolean =>
    !this.closed && Boolean(this.commands?.some((c) => c.kind === 'skill' && c.name === selector))
  waitFirst = (signal?: AbortSignal) =>
    this.firstWait ? waitForPromiseWithSignal(this.firstWait.promise, signal) : undefined
  async refresh(): Promise<void> {
    const sessionId = this.closed || this.connection.closed ? null : this.sessionId()
    if (!sessionId) {
      return
    }
    const seq = ++this.seq
    this.firstWait = seq === 1 ? Promise.withResolvers<void>() : this.firstWait
    try {
      const raw = await this.connection.request('skill/list', {
        sessionId,
        workspaceRoot: this.workspaceRoot
      })
      if (!this.closed && !this.connection.closed && seq > this.appliedSeq) {
        this.appliedSeq = seq
        this.commands = mapMuseSkillsToCommands(raw)
        this.finishFirst()
      }
    } finally {
      if (seq === 1) {
        this.finishFirst()
      }
    }
  }
  evict(selector: string): void {
    this.appliedSeq = this.seq
    this.commands = this.commands?.filter((c) => !(c.kind === 'skill' && c.name === selector))
  }
  clear(): void {
    this.closed = true
    this.appliedSeq = ++this.seq
    this.finishFirst()
  }
  private finishFirst(): void {
    this.firstWait?.resolve()
    this.firstWait = null
  }
}

export function mapMuseSkillsToCommands(raw: unknown): AgentSessionSlashCommand[] {
  const parsed = skillListResultSchema.safeParse(raw)
  const seen = new Set<string>()
  const commands: AgentSessionSlashCommand[] = []
  for (const builtin of MUSE_BUILTIN_COMMANDS) {
    seen.add(builtin.name)
    commands.push(builtin)
  }
  if (!parsed.success) {
    return commands
  }
  for (const skill of parsed.data.skills) {
    const name = skill.selector.trim()
    if (!name || seen.has(name)) {
      continue
    }
    seen.add(name)
    commands.push({
      name,
      kind: 'skill',
      description:
        skill.description?.trim() || skill.title?.trim() || skill.displayName?.trim() || '',
      ...(skill.argumentHint?.trim() ? { argumentHint: skill.argumentHint.trim() } : {})
    })
  }
  return commands
}

export type MuseMspCatalogProbeDeps = {
  resolveEnvironment: (status?: CatalogEnvironmentStatus) => Promise<NodeJS.ProcessEnv>
  refreshEnvironmentAfterMiss?: (askedAt: number) => Promise<void>
  resolveCommandSettings?: () => StructuredAgentCommandSettings
  openConnection?: (launch: ProviderProcessLaunch) => MspConnection
  homePath?: string
}

async function openEphemeralMuseServe(
  deps: MuseMspCatalogProbeDeps,
  launch: {
    command: string
    prefixArgs: readonly string[]
    cwd: string
    env: Record<string, string>
  },
  signal?: AbortSignal,
  holdTimeout?: (target: SpawnTrackedTarget) => void
): Promise<MspConnection> {
  const procLaunch: ProviderProcessLaunch = {
    command: launch.command,
    args: [...launch.prefixArgs, 'serve', '--no-session-log'],
    cwd: launch.cwd,
    env: launch.env
  }
  const connection = deps.openConnection
    ? deps.openConnection(procLaunch)
    : new StdioMspConnection(procLaunch)
  holdTimeout?.(connection)
  try {
    signal?.throwIfAborted()
    await connection.initialize({
      experimentalApi: false,
      userInputDialogs: false,
      requestedCapabilities: [],
      timeoutMs: PROBE_TIMEOUT_MS,
      ...(signal ? { signal } : {})
    })
    return connection
  } catch (error) {
    await connection.close(true).catch(() => undefined)
    throw error
  }
}

export function createMuseMspModelCatalogProbe(
  deps: MuseMspCatalogProbeDeps
): AgentModelCatalogProbe {
  const resolve = async (
    accountHome: Parameters<AgentModelCatalogProbe>[0],
    _workspace: string,
    lookup: AgentModelCatalogLookup = 'recover',
    operation?: StructuredAgentResolutionOperation
  ) => {
    assertStructuredAgentResolutionCurrent(operation)
    const cwd = deps.homePath ?? homedir()
    const accountDir = requireLegacyAgentSessionAccountHome(accountHome).path
    const status = { cachedOnly: lookup !== 'recover', stampPrefix: '' }
    const { env, command, prefixArgs } = await resolveMuseMspInvocation({
      accountDir,
      resolveEnvironment: () => deps.resolveEnvironment(status),
      commandSettings: deps.resolveCommandSettings?.(),
      refreshEnvironmentAfterMiss:
        lookup === 'recover' ? deps.refreshEnvironmentAfterMiss : undefined,
      resolveWorkingDirectory: () => cwd
    })
    assertStructuredAgentResolutionCurrent(operation)
    const configDir = env.XDG_CONFIG_HOME
      ? join(env.XDG_CONFIG_HOME, 'muse')
      : join(cwd, '.config', 'muse')
    return {
      identity: { command, prefixArgs, cwd },
      inputStamp: `${status.stampPrefix}${JSON.stringify(
        await agentModelCatalogInputStamp({
          command,
          prefixArgs,
          cwd,
          env,
          configFiles: [join(configDir, 'settings.json')]
        })
      )}`,
      run: async (
        signal?: AbortSignal,
        runOperation = operation,
        _selectedModels?: readonly string[],
        _publish?: AgentModelCatalogProgress
      ): Promise<AgentModelCatalogSuccess> => {
        assertStructuredAgentResolutionCurrent(runOperation)
        const versionCheck = await checkMuseMspVersion({ command, prefixArgs, cwd, env })
        assertStructuredAgentResolutionCurrent(runOperation)
        if (versionCheck.status === 'tooOld') {
          throw new Error(`Muse at ${command} does not meet minimum MSP version`)
        }
        let connection: MspConnection | null = null
        try {
          connection = await openEphemeralMuseServe(deps, { command, prefixArgs, cwd, env }, signal)
          const raw = await connection.request(
            'model/list',
            {},
            { timeoutMs: PROBE_TIMEOUT_MS, signal }
          )
          const catalog = parseMuseModelCatalog(raw)
          if (catalog.models.length === 0) {
            throw new Error('Muse listed no models')
          }
          const configuredModel = catalog.activeModelId ?? catalog.defaultModelId
          return {
            models: catalog.models,
            origin: 'probe',
            complete: true,
            listsEveryModel: true,
            ...(configuredModel ? { configured: { model: configuredModel } } : {})
          }
        } catch (error) {
          if (isMspAuthError(error)) {
            throw new AgentModelCatalogUnavailableError({ reason: 'notSignedIn' })
          }
          throw error
        } finally {
          await connection?.close(true).catch(() => undefined)
        }
      }
    }
  }
  return Object.assign<AgentModelCatalogProbe, Pick<AgentModelCatalogProbe, 'resolve'>>(
    async (home, options) =>
      (await resolve(home, '', 'recover', options?.operation)).run(
        options?.signal,
        options?.operation,
        options?.selectedModels,
        options?.publish
      ),
    { resolve }
  )
}

export class MuseMspAtRestCommandCatalog extends AtRestCommandCatalog {
  private readonly drain: () => Promise<void>

  constructor(
    deps: MuseMspCatalogProbeDeps & {
      resolveWorkspacePath: (workspaceId: string) => Promise<string>
    }
  ) {
    const admission = new PrioritySemaphore(2)
    const lifetime = new AbortController()
    const completions = new Set<Promise<unknown>>()
    super({
      label: 'muse-commands',
      requireExplicitRead: true,
      scanTimeoutMs: SCAN_TIMEOUT_MS,
      missingWorkspaceIsFailure: true,
      resolveWorkspacePath: deps.resolveWorkspacePath,
      accepts: (record) =>
        record.provider === 'muse' &&
        supportsSupervisedProviderChildLocation(record.location) &&
        isLegacyAgentSessionAccountHome(record.accountHome),
      scan: (record, cwd, isCurrent, _generation, contextSignal, admitted, demand) => {
        const signal = AbortSignal.any([lifetime.signal, contextSignal])
        const run = async (): Promise<AtRestCommandScan> => {
          signal.throwIfAborted()
          if (!demand.independent) {
            throw new Error('Muse command discovery requires an explicit read')
          }
          if (!isCurrent()) {
            throw new Error('Muse command context retired')
          }
          const release = await admission.acquire(0, signal)
          try {
            admitted()
            const accountDir = requireLegacyAgentSessionAccountHome(record.accountHome).path
            const { env, command, prefixArgs } = await resolveMuseMspInvocation({
              accountDir,
              resolveEnvironment: deps.resolveEnvironment,
              commandSettings: deps.resolveCommandSettings?.(),
              refreshEnvironmentAfterMiss: deps.refreshEnvironmentAfterMiss,
              resolveWorkingDirectory: () => cwd
            })
            let connection: MspConnection | null = null
            try {
              connection = await openEphemeralMuseServe(
                deps,
                { command, prefixArgs, cwd, env },
                signal,
                (target) => demand.holdTimeout(target)
              )
              const raw = await connection.request(
                'skill/list',
                { workspaceRoot: cwd },
                { timeoutMs: PROBE_TIMEOUT_MS, signal }
              )
              return { commands: mapMuseSkillsToCommands(raw), fromAgent: true }
            } finally {
              await connection?.close(true).catch(() => undefined)
            }
          } finally {
            release()
          }
        }
        const task = run()
        completions.add(task)
        void task.finally(() => completions.delete(task))
        return task
      }
    })
    const disposeCatalog = this.dispose
    this.dispose = () => {
      lifetime.abort(new Error('Muse command catalog closed'))
      disposeCatalog()
    }
    this.drain = async () => {
      while (completions.size > 0) {
        await Promise.allSettled(completions)
      }
    }
  }

  async closeAll(): Promise<void> {
    this.dispose()
    await this.drain()
  }
}
