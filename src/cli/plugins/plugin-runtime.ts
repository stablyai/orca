import { HOSTS_BEFORE, isMethodMissing } from '#shared/older-versions/hosts-before'
import { existsSync } from 'node:fs'
import { isAbsolute, resolve } from 'node:path'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import type { TypedCallRest, TypedReplyMethod } from '#shared/rpc-contract/rpc-typed-call'
import type { CommandHandler, HandlerContext } from '../dispatch/dispatch'
import { printPluginResult, requirePluginPathArg } from './plugin-cli-output'
import { RuntimeClientError, RuntimeRpcFailureError } from '../runtime/connection/types'
import {
  approvalFingerprintOf,
  approvalRerunCommand,
  nextStepsOf,
  pendingApprovalsOf,
  perPluginApprovalCommands
} from './plugin-approval-rerun'
import { isQualifiedPluginKey } from '#shared/plugins/frames/plugin-tab-key'
import type { PluginHostListEntry } from '#shared/plugins/plugin-list-entry'

export type DevLoadResult = RpcResultByMethod['plugins.devLoad']
export type LogsResult = RpcResultByMethod['plugins.getLogs']

/** The plugin methods whose reply is in the shared map. */
export type PluginMethod = Extract<TypedReplyMethod, `plugins.${string}`>

const APPROVAL_CODES = new Set(['approval_required', 'approval_stale'])

export function stringFlag(ctx: HandlerContext, name: string): string | undefined {
  const value = ctx.flags.get(name)
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

export function translatePluginRpcError(
  ctx: HandlerContext,
  method: string,
  error: unknown
): unknown {
  if (!(error instanceof RuntimeRpcFailureError)) {
    return error
  }
  const { code, message, data } = error.response.error
  if (isMethodMissing(error, HOSTS_BEFORE.v1_4_252)) {
    return new RuntimeClientError(
      'runtime_unsupported',
      `The Orca host this command reached is too old for \`${method}\`.`,
      { nextSteps: ['Update Orca on that host, then run the command again.'] }
    )
  }
  const fingerprint = approvalFingerprintOf(data)
  const pending = pendingApprovalsOf(data)
  if (APPROVAL_CODES.has(code) && fingerprint === null && pending.length > 0) {
    const nextSteps = nextStepsOf(data).filter((step) => !step.startsWith('To approve '))
    return new RuntimeClientError(code, message, {
      ...(typeof data === 'object' ? data : {}),
      nextSteps: [...nextSteps, ...perPluginApprovalCommands(ctx, pending)]
    })
  }
  if (!APPROVAL_CODES.has(code) || fingerprint === null || typeof data !== 'object') {
    return error
  }
  const command = approvalRerunCommand(ctx.rawArgs ?? [], fingerprint)
  // The approve command goes last: the tail of the output is what the user reads next.
  const nextSteps = [
    ...nextStepsOf(data).filter(
      (step) => !step.startsWith('To approve, run the same command again')
    ),
    `To approve, run: ${command}`
  ]
  return new RuntimeClientError(code, message, { ...data, command, nextSteps })
}

/** `Arm` names the reply these params ask for, where a method has several. */
export function callPlugins<Method extends PluginMethod, Arm = unknown>(
  ctx: HandlerContext,
  method: Method,
  ...rest: TypedCallRest<Method, { timeoutMs?: number }>
): Promise<Extract<RpcResultByMethod[Method], Arm>>
export async function callPlugins<Method extends PluginMethod>(
  ctx: HandlerContext,
  method: Method,
  params?: unknown,
  options?: { timeoutMs?: number }
) {
  try {
    const reply = options
      ? await ctx.client.call<RpcResultByMethod[Method]>(method, params, options)
      : await ctx.client.call<RpcResultByMethod[Method]>(method, params)
    return reply.result
  } catch (error) {
    throw translatePluginRpcError(ctx, method, error)
  }
}

/** Development folders are paths on the Orca host, which may not be this machine. */
export function resolveHostPluginPath(ctx: HandlerContext, value: string): string {
  if (process.env.ORCA_CLI_CWD) {
    throw new RuntimeClientError(
      'invalid_environment',
      'This shell forwards orca to an Orca host on another machine, which cannot read this folder. Run the command on the machine that runs Orca, or pass --environment for an Orca server that has the folder.'
    )
  }
  if (isAbsolute(value)) {
    return value
  }
  if (ctx.client.isRemote) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Pass an absolute path on the Orca server; a relative path names a folder on this machine.'
    )
  }
  return resolve(ctx.cwd, value)
}

/** A `<dir|plugin-key>` argument as host params; a folder wins, since one may be named like a key. */
export function devTargetParams(
  ctx: HandlerContext,
  target: string
): { pluginKey: string } | { path: string } {
  const localFolder = !ctx.client.isRemote && existsSync(resolve(ctx.cwd, target))
  return !localFolder && !isAbsolute(target) && isQualifiedPluginKey(target)
    ? { pluginKey: target }
    : { path: resolveHostPluginPath(ctx, target) }
}

export function formatPluginRow(plugin: PluginHostListEntry): string {
  const tags = [plugin.execution, plugin.isDev ? 'dev' : null, plugin.official ? 'official' : null]
  return `${plugin.pluginKey} ${plugin.version}  ${plugin.status}  ${tags.filter(Boolean).join(', ')}${plugin.error ? `\n  ${plugin.error}` : ''}`
}

function formatDevLoad(result: DevLoadResult): string {
  const how =
    result.approval === 'approve-flag'
      ? 'approved with --approve'
      : result.approval === 'content-only'
        ? 'content only, no approval needed'
        : 'already approved'
  return [
    `${result.added ? 'Loaded' : 'Reloaded'} ${result.pluginKey} from ${result.path} (${how}).`,
    result.plugin ? formatPluginRow(result.plugin) : '',
    'Orca reloads it (and restarts its worker) when its files change; `orca plugin logs` shows what it printed.'
  ]
    .filter(Boolean)
    .join('\n')
}

async function devLoad(ctx: HandlerContext, path: string): Promise<void> {
  const result = await callPlugins(ctx, 'plugins.devLoad', {
    path,
    approvalFingerprint: stringFlag(ctx, 'approve')
  })
  const typeFiles = await refreshDevTypes(ctx, path)
  printPluginResult(
    ctx,
    { ...result, typeFiles },
    [formatDevLoad(result), ...typeFiles.map((file) => `Refreshed ${file}`)].join('\n')
  )
}

/** Why best effort and local only: typings help the editor; a remote host's folder is not here. */
export async function refreshDevTypes(ctx: HandlerContext, path: string): Promise<string[]> {
  if (ctx.client.isRemote) {
    return []
  }
  // Lazy: the manifest schema it parses with is heavy for every other runtime command.
  const types = await import('./authoring/plugin-type-files.js')
  if (!(await types.pluginFolderWantsTypes(path))) {
    return []
  }
  return types
    .writePluginTypeFiles(path)
    .then((files) => files.filter((file) => file.endsWith('.d.ts')))
    .catch(() => [])
}

export function requirePluginKey(ctx: HandlerContext): string {
  const key = stringFlag(ctx, 'plugin')
  if (!key || !isQualifiedPluginKey(key)) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Pass a plugin key such as acme.dusk; `orca plugin list` shows them.'
    )
  }
  return key
}

async function setEnabled(ctx: HandlerContext, enabled: boolean): Promise<void> {
  const pluginKey = requirePluginKey(ctx)
  const list = await callPlugins(ctx, 'plugins.setEnabled', {
    pluginKey,
    enabled,
    ...(enabled ? { approvalFingerprint: stringFlag(ctx, 'approve') } : {})
  })
  const plugin = list.find((entry) => entry.pluginKey === pluginKey) ?? null
  printPluginResult(
    ctx,
    { pluginKey, enabled, plugin },
    plugin ? formatPluginRow(plugin) : `${pluginKey} ${enabled ? 'enabled' : 'disabled'}`
  )
}

async function setSystemEnabled(ctx: HandlerContext, enabled: boolean): Promise<void> {
  const result = await callPlugins(ctx, 'plugins.setSystemEnabled', { enabled })
  const rows = result.plugins.map(formatPluginRow)
  printPluginResult(
    ctx,
    result,
    enabled
      ? ['Plugins are on. Only plugins approved earlier run.', ...rows].join('\n')
      : 'Plugins are off. No plugin runs; installs and approvals are kept. Automations plugins created are paused.'
  )
}

export const PLUGIN_RUNTIME_HANDLERS: Record<string, CommandHandler> = {
  'plugin list': async (ctx) => {
    const plugins = await callPlugins(ctx, 'plugins.list')
    printPluginResult(
      ctx,
      { plugins },
      plugins.length === 0 ? 'No plugins.' : plugins.map(formatPluginRow).join('\n')
    )
  },
  'plugin logs': async (ctx) => {
    const result = await callPlugins(ctx, 'plugins.getLogs', {
      pluginKey: requirePluginKey(ctx)
    })
    printPluginResult(
      ctx,
      result,
      result.lines.length === 0
        ? `No log lines from ${result.pluginKey}.`
        : result.lines
            .map((line) => `${new Date(line.ts).toISOString()} ${line.level} ${line.line}`)
            .join('\n')
    )
  },
  'plugin restart': async (ctx) => {
    const result = await callPlugins(ctx, 'plugins.restart', { pluginKey: requirePluginKey(ctx) })
    const { pluginKey, plugin } = result
    let message = plugin ? formatPluginRow(plugin) : `Requested a worker restart for ${pluginKey}.`
    if (plugin?.status === 'running') {
      message = `Restarted ${pluginKey}'s worker. It is running the current code.`
    } else if (plugin?.status === 'idle') {
      message = `Stopped ${pluginKey}'s worker. Its next command or event starts the current code.`
    }
    printPluginResult(ctx, result, message)
  },
  'plugin enable': (ctx) => setEnabled(ctx, true),
  'plugin disable': (ctx) => setEnabled(ctx, false),
  'plugin system on': (ctx) => setSystemEnabled(ctx, true),
  'plugin system off': (ctx) => setSystemEnabled(ctx, false),
  'plugin dev load': (ctx) =>
    devLoad(ctx, resolveHostPluginPath(ctx, requirePluginPathArg(ctx, 'dir'))),
  'plugin dev reload': async (ctx) => {
    const dir = stringFlag(ctx, 'dir')
    if (dir) {
      await devLoad(ctx, resolveHostPluginPath(ctx, dir))
      return
    }
    const plugins = await callPlugins(ctx, 'plugins.refresh')
    printPluginResult(ctx, { plugins }, `Reloaded ${plugins.length} plugin(s).`)
  },
  'plugin dev inspect': async (ctx) => {
    const result = await callPlugins(ctx, 'plugins.devInspect', {
      pluginKey: requirePluginKey(ctx)
    })
    printPluginResult(
      ctx,
      result,
      result.opened === 0
        ? `${result.pluginKey} has no open panel or editor; open one in Orca, then run this again.`
        : `Opened DevTools for ${result.opened} ${result.pluginKey} frame(s).`
    )
  },
  'plugin dev unload': async (ctx) => {
    const params = devTargetParams(ctx, requirePluginPathArg(ctx, 'target'))
    const result = await callPlugins(ctx, 'plugins.devUnload', params)
    printPluginResult(ctx, result, `Unloaded ${result.pluginKey ?? 'the folder'} (${result.path}).`)
  }
}
