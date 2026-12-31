// Bounded live ACP connection probe: verifies initialize, reads auth methods, and optionally discovers models.

import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import * as z from 'zod'
import { errorMessage } from '#shared/errors/error-message'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import type {
  AcpRegistryProbeAuthMethod,
  AcpRegistryProbeResult
} from '#shared/acp/acp-registry-types'
import { onHostShutdown } from '../../host/host-shutdown-state'
import { resolveStructuredAgentCommandAsync } from '../../native-chat/agent-launch/structured-agent-command-resolution'
import { GENERIC_ACP_DIALECT } from '../acp-dialects/acp-dialect'
import type { AuthMethod, SessionNotification } from '../generated/acp-protocol.generated'
import { AcpStructuredOptions } from '../options/acp-structured-options'
import { createAcpAgentConnection } from '../process/acp-agent-connection'
import { AcpAuthRequiredError } from '../transport/acp-errors'

const PROBE_TIMEOUT_MS = 20_000
const MODEL_GRACE_MS = 2_500
const DELETE_TIMEOUT_MS = 3_000
const SHELL_SAFE_TOKEN = /^[A-Za-z0-9_@%+=:,./-]+$/

function shellToken(token: string): string {
  return SHELL_SAFE_TOKEN.test(token) ? token : `'${token.replaceAll("'", "'\\''")}'`
}

function safeWebUrl(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length === 0 || value.length > 1024) {
    return undefined
  }
  try {
    const parsed = new URL(value)
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.href : undefined
  } catch {
    return undefined
  }
}

const AuthMethodExtensionSchema = lazyZodSchema(() =>
  z.object({
    type: z.string().optional(),
    vars: z.array(z.object({ name: z.string().optional() }).passthrough()).optional(),
    args: z.array(z.unknown()).optional(),
    link: z.unknown().optional()
  })
)

export function normalizeAcpProbeAuthMethods(
  methods: readonly AuthMethod[] | undefined,
  spawn: { command: string; args: readonly string[] }
): AcpRegistryProbeAuthMethod[] {
  const result: AcpRegistryProbeAuthMethod[] = []
  for (const method of (methods ?? []).slice(0, 16)) {
    const ext = AuthMethodExtensionSchema.safeParse(method)
    const rawType = ext.success ? ext.data.type : undefined
    const type: AcpRegistryProbeAuthMethod['type'] =
      rawType === 'terminal' ? 'terminal' : rawType === 'env_var' ? 'env_var' : 'agent'
    const envVarNames =
      type === 'env_var' && ext.success && ext.data.vars
        ? ext.data.vars
            .flatMap((entry) => {
              const name = entry.name?.trim()
              return name ? [name] : []
            })
            .slice(0, 12)
        : undefined
    const terminalArgs =
      type === 'terminal' && ext.success && ext.data.args
        ? ext.data.args.filter((arg): arg is string => typeof arg === 'string')
        : []
    const command =
      type === 'terminal'
        ? [spawn.command, ...spawn.args, ...terminalArgs].map(shellToken).join(' ')
        : undefined
    const link = type === 'env_var' && ext.success ? safeWebUrl(ext.data.link) : undefined
    result.push({
      id: method.id,
      name: method.name?.trim() || method.id,
      ...(method.description?.trim()
        ? { description: method.description.trim().slice(0, 512) }
        : {}),
      type,
      ...(command ? { command } : {}),
      ...(envVarNames && envVarNames.length > 0 ? { envVarNames } : {}),
      ...(link ? { link } : {})
    })
  }
  return result
}

export async function isolateDeepSeekProbeArgs(
  command: string,
  args: readonly string[],
  tempDir: string
): Promise<{ args: string[]; isolated: boolean }> {
  const executable = command.split(/[\\/]/).at(-1) ?? ''
  if (!/^dsh(?:\.cmd|\.exe)?$/i.test(executable)) {
    return { args: [...args], isolated: false }
  }
  const sep = args.indexOf('--')
  const launcherArgs = sep === -1 ? args : args.slice(0, sep)
  const usesAcpProfile =
    launcherArgs[0] === 'acp' ||
    launcherArgs.includes('--profile=acp') ||
    launcherArgs.some((arg, index) => arg === '--profile' && launcherArgs[index + 1] === 'acp')
  if (!usesAcpProfile) {
    return { args: [...args], isolated: false }
  }
  // DeepSeek Harness persists session/new before any prompt and does not advertise session/delete.
  const patchPath = join(tempDir, 'dsh-probe-patch.json')
  await writeFile(
    patchPath,
    JSON.stringify([
      { id: 'session-persistence-jsonl', config: { root: join(tempDir, 'sessions') } },
      { id: 'session-projection-cache', disabled: true }
    ]),
    'utf8'
  )
  return {
    args: [...launcherArgs, '--patch', patchPath, ...args.slice(launcherArgs.length)],
    isolated: true
  }
}

/** Spawns an ACP server in an isolated temp folder, verifies initialize, and inspects auth & models. */
export async function probeCustomAcpAgent(input: {
  command: string
  args: readonly string[]
  env?: Readonly<Record<string, string>>
  signal?: AbortSignal
}): Promise<AcpRegistryProbeResult> {
  const tempDir = await mkdtemp(join(tmpdir(), 'orca-acp-probe-'))
  const startedAt = Date.now()
  const shutdown = new AbortController()
  const unsubscribeShutdown = onHostShutdown(() =>
    shutdown.abort(new Error('Application is shutting down'))
  )
  const cancelSignal = input.signal
    ? AbortSignal.any([input.signal, shutdown.signal])
    : shutdown.signal
  const preSpawnSignal = AbortSignal.any([cancelSignal, AbortSignal.timeout(PROBE_TIMEOUT_MS)])
  const options = new AcpStructuredOptions(GENERIC_ACP_DIALECT)
  let resolveDelayedModels: (() => void) | null = null
  let sessionStarted = false
  let sessionId: string | null = null
  let canDelete = false
  let connection: ReturnType<typeof createAcpAgentConnection> | null = null

  try {
    const { args: spawnArgs, isolated } = await isolateDeepSeekProbeArgs(
      input.command,
      input.args,
      tempDir
    )
    const onSessionUpdate = (notification: SessionNotification): void => {
      const update = notification.update
      if (update.sessionUpdate === 'config_option_update') {
        options.adoptConfigOptions(update.configOptions)
        if (options.read().models.length > 0) {
          resolveDelayedModels?.()
          resolveDelayedModels = null
        }
      } else if (update.sessionUpdate === 'available_commands_update') {
        options.adoptCommands(update.availableCommands)
      }
    }
    const spawnEnv: Record<string, string> = {}
    for (const [key, value] of Object.entries(process.env)) {
      if (typeof value === 'string') {
        spawnEnv[key] = value
      }
    }
    if (input.env) {
      Object.assign(spawnEnv, input.env)
    }
    const resolvePromise = resolveStructuredAgentCommandAsync(
      input.command,
      {},
      {
        pathEnv: spawnEnv.PATH ?? spawnEnv.Path,
        homePath: spawnEnv.HOME ?? spawnEnv.USERPROFILE ?? homedir()
      },
      { command: input.command }
    )
    const resolvedCommand = await new Promise<Awaited<typeof resolvePromise>>((resolve, reject) => {
      if (preSpawnSignal.aborted) {
        reject(preSpawnSignal.reason ?? new Error('Probe aborted'))
        return
      }
      const onResolveAbort = (): void => reject(preSpawnSignal.reason ?? new Error('Probe aborted'))
      preSpawnSignal.addEventListener('abort', onResolveAbort, { once: true })
      resolvePromise.then(
        (value) => {
          preSpawnSignal.removeEventListener('abort', onResolveAbort)
          resolve(value)
        },
        (error) => {
          preSpawnSignal.removeEventListener('abort', onResolveAbort)
          reject(error)
        }
      )
    })
    preSpawnSignal.throwIfAborted()
    const activeConnection = createAcpAgentConnection(
      {
        command: resolvedCommand.command,
        args: [...resolvedCommand.prefixArgs, ...spawnArgs],
        cwd: tempDir,
        env: spawnEnv
      },
      {
        clientCapabilities: { elicitation: { form: {}, url: {} } }
      }
    )
    connection = activeConnection
    const unsubscribe = activeConnection.subscribe((event) => {
      if (event.kind === 'known') {
        onSessionUpdate(event.notification)
      }
    })

    const deadline = new AbortController()
    const probeSignal = AbortSignal.any([cancelSignal, deadline.signal])
    const remainingMs = Math.max(1, PROBE_TIMEOUT_MS - (Date.now() - startedAt))
    let done = false
    let deadlineTimer: ReturnType<typeof setTimeout> | undefined
    const onAbort = (): void => {
      void activeConnection.close().catch(() => undefined)
    }
    if (probeSignal.aborted) {
      onAbort()
    } else {
      probeSignal.addEventListener('abort', onAbort, { once: true })
    }
    const armDeadline = (): void => {
      if (done || probeSignal.aborted || deadlineTimer !== undefined) {
        return
      }
      deadlineTimer = setTimeout(
        () => deadline.abort(new Error('The operation was aborted due to timeout')),
        remainingMs
      )
    }
    if (activeConnection.pid === undefined) {
      void activeConnection.spawned.then(armDeadline)
    } else {
      armDeadline()
    }

    try {
      probeSignal.throwIfAborted()
      const initialized = await activeConnection.initialize()
      const authMethods = normalizeAcpProbeAuthMethods(initialized.authMethods, {
        command: input.command,
        args: input.args
      })
      const agentName = initialized.agentInfo?.name?.trim() || undefined
      const agentVersion = initialized.agentInfo?.version?.trim() || undefined
      canDelete = Boolean(initialized.agentCapabilities?.sessionCapabilities?.delete)

      if (!canDelete && !isolated) {
        return {
          ok: true,
          ...(agentName ? { agentName } : {}),
          ...(agentVersion ? { agentVersion } : {}),
          authMethods,
          models: [],
          slashCommandCount: 0
        }
      }

      try {
        const started = await activeConnection.start({ cwd: tempDir, mcpServers: [] })
        sessionStarted = true
        sessionId = started.sessionId
        options.adoptSession(started.response, 'new')
        if (options.read().models.length === 0) {
          await new Promise<void>((resolve) => {
            const timer = setTimeout(() => {
              resolveDelayedModels = null
              resolve()
            }, MODEL_GRACE_MS)
            resolveDelayedModels = () => {
              clearTimeout(timer)
              resolve()
            }
          })
        }
      } catch (sessionError) {
        if (sessionError instanceof AcpAuthRequiredError) {
          const updatedMethods =
            sessionError.authMethods.length > 0
              ? normalizeAcpProbeAuthMethods(sessionError.authMethods, {
                  command: input.command,
                  args: input.args
                })
              : authMethods
          return {
            ok: true,
            ...(agentName ? { agentName } : {}),
            ...(agentVersion ? { agentVersion } : {}),
            authRequired: true,
            authMethods: updatedMethods,
            models: [],
            slashCommandCount: 0
          }
        }
        return {
          ok: true,
          ...(agentName ? { agentName } : {}),
          ...(agentVersion ? { agentVersion } : {}),
          authMethods,
          models: [],
          slashCommandCount: 0
        }
      }

      const models = options.read().models.map((model) => ({ id: model.id, name: model.label }))
      return {
        ok: true,
        ...(agentName ? { agentName } : {}),
        ...(agentVersion ? { agentVersion } : {}),
        authMethods,
        models,
        slashCommandCount: options.readCommands()?.length ?? 0
      }
    } finally {
      done = true
      clearTimeout(deadlineTimer)
      unsubscribe()
      probeSignal.removeEventListener('abort', onAbort)
    }
  } catch (error) {
    return {
      ok: false,
      authMethods: [],
      models: [],
      slashCommandCount: 0,
      error: errorMessage(error)
    }
  } finally {
    unsubscribeShutdown()
    const active = connection
    if (active && sessionStarted && sessionId && canDelete) {
      await Promise.race([
        active.deleteSession(sessionId).catch(() => undefined),
        new Promise<void>((resolve) => setTimeout(resolve, DELETE_TIMEOUT_MS))
      ])
    }
    await connection?.close().catch(() => undefined)
    await rm(tempDir, { recursive: true, force: true }).catch(() => undefined)
  }
}
