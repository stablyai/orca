import { readFile, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { getAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import type { AgentHookInstallStatus } from '../../../shared/agent-hook-listener/configuration/agent-hook-types'
import {
  CLAUDE_HOOK_PLUGIN_NAME,
  CLAUDE_PERMISSION_HOOK_PLUGIN_NAME,
  CLAUDE_PERMISSION_LAUNCH_SCRIPT,
  CLAUDE_VALUE_OPTIONS_FILE
} from '../../../shared/agent-hook-listener/providers/claude/claude-hook-plugin'
import { agentRequiredValueOptions } from '#shared/agent-session/options/launch/agent-session-option-agent-args'
import { getPowerShellClaudePermissionScript } from '#shared/shell/launch/agents/claude-shell-function'
import { isPlainRecord } from '../../../shared/validation/plain-record'
import type {
  HookCommandConfig,
  HookDefinition,
  HooksConfig
} from '../../agent-hooks/installation/configuration/hook-config-schema'
import { parseHooksJsonText } from '../../agent-hooks/installation/configuration/hooks-json-read'
import { writeHooksJsonAsync } from '../../agent-hooks/installation/configuration/hooks-json-write-async'
import { claudeManagedHookForms } from './claude-async-permission-request'
import { getInstalledManagedEventHookForms } from './claude-managed-event-hook'
import { CLAUDE_MANAGED_EVENTS, type ClaudeManagedHookPlan } from './claude-managed-hook-events'
import { orcaPermissionRows } from './claude-permission-hook-rows'
import { hasSameManagedHookInvocation, type ClaudeCompatibleHookSettings } from './hook-settings'

const PLUGIN_MANIFEST = {
  name: CLAUDE_HOOK_PLUGIN_NAME,
  version: '1.0.0',
  description: 'Orca agent status hooks for Claude config folders that have none',
  author: { name: 'stablyai' },
  license: 'MIT'
}

const PERMISSION_PLUGIN_MANIFEST = {
  ...PLUGIN_MANIFEST,
  name: CLAUDE_PERMISSION_HOOK_PLUGIN_NAME,
  description: "Orca's permission request hook, for Claude settings that don't have it"
}

// One write at a time, and only the latest request waits: a quick on/off toggle lands in order and a burst costs one pass.
let running = false
let pending: { label: string; run: () => Promise<void> } | null = null

function enqueue(label: string, run: () => Promise<void>): void {
  pending = { label, run }
  if (running) {
    return
  }
  running = true
  void (async () => {
    while (pending) {
      const next: { label: string; run: () => Promise<void> } = pending
      pending = null
      await next.run().catch((error: unknown) => {
        console.warn(`[agent-hooks] Claude hook plugin ${next.label} failed`, error)
      })
    }
    running = false
  })()
}

/** Fixed path, so a pane's env stays valid while the hook set changes underneath it. */
export function getClaudeHookPluginDir(userDataPath: string): string {
  return join(userDataPath, 'claude-hook-plugin', CLAUDE_HOOK_PLUGIN_NAME)
}

export function getClaudePermissionHookPluginDir(userDataPath: string): string {
  return join(userDataPath, 'claude-hook-plugin', CLAUDE_PERMISSION_HOOK_PLUGIN_NAME)
}

function permissionHooksPath(root: string): string {
  return join(root, 'hooks', 'hooks.json')
}

async function readPermissionRows(path: string): Promise<HookDefinition[]> {
  const raw = await readFile(path, 'utf8').catch(() => '')
  return orcaPermissionRows(parseHooksJsonText(raw)?.hooks?.PermissionRequest)
}

/** Says whether this host uses the skip variable, for accounts: the user's own settings may keep a hook for other reasons. */
const PERMISSION_HOOK_MOVES_FILE = 'moves.json'

/** Whether accounts may give up Orca's hook: this host uses the variable, and the plugin is on disk. */
export async function claudePermissionHookMoves(userDataPath: string): Promise<boolean> {
  const path = join(getClaudePermissionHookPluginDir(userDataPath), PERMISSION_HOOK_MOVES_FILE)
  const [raw, rows] = await Promise.all([
    readFile(path, 'utf8').catch(() => ''),
    readClaudePermissionHookPlugin(userDataPath)
  ])
  return rows.length > 0 && parseHooksJsonText(raw)?.moves === true
}

/** The published plugin's PermissionRequest rows; empty when it isn't published. */
export function readClaudePermissionHookPlugin(userDataPath: string): Promise<HookDefinition[]> {
  return readPermissionRows(permissionHooksPath(getClaudePermissionHookPluginDir(userDataPath)))
}

/** Every account loads the one plugin, so an account's own choice of an async hook waits beside its home. */
function profilePermissionRowsPath(configDir: string): string {
  return join(dirname(configDir), 'permission-hook.json')
}

/** The approval row the settings of this home gave up. */
export function readMovedClaudePermissionHook(configDir?: string): Promise<HookDefinition[]> {
  return configDir === undefined
    ? readClaudePermissionHookPlugin(getAppEnvironment().getPath('userData'))
    : readPermissionRows(profilePermissionRowsPath(configDir))
}

// Every request counts here: settings give up their hook on the word of a publish.
let permissionPluginWork: Promise<unknown> = Promise.resolve()

function inPermissionPluginOrder<T>(run: () => Promise<T>): Promise<T> {
  const result = permissionPluginWork.then(run)
  permissionPluginWork = result.catch(() => {})
  return result
}

async function publishVerified(
  path: string,
  value: Record<string, unknown> | string
): Promise<void> {
  const serialized = typeof value === 'string' ? value : `${JSON.stringify(value, null, 2)}\n`
  await writeHooksJsonAsync(path, {}, { serialized })
  if ((await readFile(path, 'utf8')) !== serialized) {
    throw new Error(`${path} was changed while Orca published it`)
  }
}

async function publishPermissionPlugin(rows: HookDefinition[], moves: boolean): Promise<void> {
  const root = getClaudePermissionHookPluginDir(getAppEnvironment().getPath('userData'))
  await inPermissionPluginOrder(async () => {
    await publishVerified(
      join(root, CLAUDE_VALUE_OPTIONS_FILE),
      `${agentRequiredValueOptions('claude').join('\n')}\n`
    )
    await publishVerified(
      join(root, CLAUDE_PERMISSION_LAUNCH_SCRIPT),
      getPowerShellClaudePermissionScript()
    )
    await publishVerified(join(root, '.claude-plugin', 'plugin.json'), PERMISSION_PLUGIN_MANIFEST)
    // A launch loads the plugin once this file is there, so accounts may count on it only after.
    await publishVerified(permissionHooksPath(root), { hooks: { PermissionRequest: rows } })
    await publishVerified(join(root, PERMISSION_HOOK_MOVES_FILE), { moves })
  })
}

/** Resolves true once these rows are on disk outside this home's settings; only then may those drop theirs. */
export async function publishMovedClaudePermissionHook(
  rows: HookDefinition[],
  moves: boolean,
  configDir?: string
): Promise<boolean> {
  try {
    await (configDir === undefined
      ? publishPermissionPlugin(rows, moves)
      : publishVerified(profilePermissionRowsPath(configDir), {
          hooks: { PermissionRequest: rows }
        }))
    return true
  } catch (error) {
    console.warn("[agent-hooks] Orca's Claude permission hook could not be published", error)
    return false
  }
}

/** Reuse Orca's merged entries, keeping already-installed managed events when version lookup failed. */
function buildClaudeHookPluginHooks(
  merged: NonNullable<HooksConfig['hooks']>,
  plan: ClaudeManagedHookPlan,
  formsFor: (eventName: string) => HookCommandConfig[]
): NonNullable<HooksConfig['hooks']> {
  const hooks: NonNullable<HooksConfig['hooks']> = {}
  for (const { eventName, definition } of CLAUDE_MANAGED_EVENTS) {
    const rows = merged[eventName]
    if (plan.install.some((e) => e.eventName === eventName)) {
      hooks[eventName] = rows.slice(-1)
    } else if (!plan.retire.some((e) => e.eventName === eventName) && Array.isArray(rows)) {
      const forms = claudeManagedHookForms(eventName, formsFor(eventName))
      for (let i = rows.length - 1; i >= 0 && !hooks[eventName]; i -= 1) {
        const row = rows[i]
        const nested = isPlainRecord(row) && Array.isArray(row.hooks) ? row.hooks : []
        for (let j = nested.length - 1; j >= 0 && !hooks[eventName]; j -= 1) {
          const hook = nested[j]
          if (isPlainRecord(hook) && hook.type === 'command') {
            const form = forms.find((f) => hasSameManagedHookInvocation(hook, f))
            if (form) {
              const kept = typeof hook.async === 'boolean' ? { ...form, async: hook.async } : form
              hooks[eventName] = [{ ...definition, hooks: [kept] }]
            }
          }
        }
      }
    }
  }
  return hooks
}

/** A Claude started with a config folder that has no Orca hooks loads these through its pane's shell function. */
export function publishClaudeHookPlugin(
  service: { agent: AgentHookInstallStatus['agent']; settings: ClaudeCompatibleHookSettings },
  merged: NonNullable<HooksConfig['hooks']>,
  plan: ClaudeManagedHookPlan,
  scriptPath: string,
  exePath: string | null
): void {
  if (service.agent !== 'claude') {
    return
  }
  const root = getClaudeHookPluginDir(getAppEnvironment().getPath('userData'))
  enqueue('publish', async () => {
    await writeHooksJsonAsync(join(root, '.claude-plugin', 'plugin.json'), PLUGIN_MANIFEST)
    await writeHooksJsonAsync(join(root, 'hooks', 'hooks.json'), {
      hooks: buildClaudeHookPluginHooks(merged, plan, (eventName) =>
        getInstalledManagedEventHookForms(eventName, scriptPath, service.settings, exePath)
      )
    })
  })
}

export function removeClaudeHookPlugin(agent: AgentHookInstallStatus['agent']): void {
  if (agent === 'claude') {
    const userDataPath = getAppEnvironment().getPath('userData')
    enqueue('removal', () =>
      rm(getClaudeHookPluginDir(userDataPath), { recursive: true, force: true })
    )
    void inPermissionPluginOrder(() =>
      rm(getClaudePermissionHookPluginDir(userDataPath), { recursive: true, force: true })
    ).catch((error: unknown) => {
      console.warn('[agent-hooks] Claude permission hook plugin removal failed', error)
    })
  }
}
