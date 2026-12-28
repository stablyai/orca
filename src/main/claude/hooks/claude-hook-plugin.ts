import { rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { getAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import type { AgentHookInstallStatus } from '../../../shared/agent-hook-listener/configuration/agent-hook-types'
import { CLAUDE_HOOK_PLUGIN_NAME } from '../../../shared/agent-hook-listener/providers/claude/claude-hook-plugin'
import { isPlainRecord } from '../../../shared/validation/plain-record'
import type {
  HookCommandConfig,
  HooksConfig
} from '../../agent-hooks/installation/configuration/hook-config-schema'
import { writeHooksJsonAsync } from '../../agent-hooks/installation/configuration/hooks-json-write-async'
import { claudeManagedHookForms } from './claude-async-permission-request'
import { getInstalledManagedEventHookForms } from './claude-managed-event-hook'
import { CLAUDE_MANAGED_EVENTS, type ClaudeManagedHookPlan } from './claude-managed-hook-events'
import { hasSameManagedHookInvocation, type ClaudeCompatibleHookSettings } from './hook-settings'

const PLUGIN_MANIFEST = {
  name: CLAUDE_HOOK_PLUGIN_NAME,
  version: '1.0.0',
  description: 'Orca agent status hooks for Claude config folders that have none',
  author: { name: 'stablyai' },
  license: 'MIT'
}

// One write at a time, and only the latest request waits: a quick on/off toggle lands in order and a burst costs one pass.
type PluginWrite = {
  label: 'publish' | 'removal' | 'refresh'
  run: () => Promise<void>
  refresh?: () => Promise<void>
}
let running: PluginWrite['label'] | undefined
let pending: PluginWrite | null = null

function enqueue(label: PluginWrite['label'], run: () => Promise<void>): void {
  if (label === 'refresh' && pending) {
    if (pending.label === 'publish') {
      pending.refresh = run
      return
    }
    if (pending.label === 'removal') {
      return
    }
  }
  pending = { label, run }
  if (running) {
    return
  }
  void (async () => {
    while (pending) {
      const next: PluginWrite = pending
      pending = null
      running = next.label
      try {
        await next.run()
        await next.refresh?.()
      } catch (error) {
        console.warn(`[agent-hooks] Claude hook plugin ${next.label} failed`, error)
      }
    }
    running = undefined
  })()
}

export function refreshClaudeHookPlugin(edit: (configPath: string) => Promise<void>): void {
  const { config } = claudeHookPluginFiles()
  enqueue('refresh', () => edit(config))
}

/** Fixed path, so a pane's env stays valid while the hook set changes underneath it. */
export function getClaudeHookPluginDir(userDataPath: string): string {
  return join(userDataPath, 'claude-hook-plugin', CLAUDE_HOOK_PLUGIN_NAME)
}

function claudeHookPluginFiles() {
  const root = getClaudeHookPluginDir(getAppEnvironment().getPath('userData'))
  return {
    manifest: join(root, '.claude-plugin', 'plugin.json'),
    config: join(root, 'hooks', 'hooks.json')
  }
}

/** Publication can outlive the first launch. A later launch should repair a missing plugin. */
export async function hasClaudeHookPlugin(): Promise<boolean> {
  if (running === 'publish' || pending?.label === 'publish') {
    return true
  }
  const files = Object.values(claudeHookPluginFiles())
  const entries = await Promise.all(files.map((path) => stat(path).catch(() => null)))
  return entries.every((entry) => entry?.isFile() && entry.size > 0)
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
  const { manifest, config } = claudeHookPluginFiles()
  enqueue('publish', async () => {
    await writeHooksJsonAsync(manifest, PLUGIN_MANIFEST)
    await writeHooksJsonAsync(config, {
      hooks: buildClaudeHookPluginHooks(merged, plan, (eventName) =>
        getInstalledManagedEventHookForms(eventName, scriptPath, service.settings, exePath)
      )
    })
  })
}

export function removeClaudeHookPlugin(agent: AgentHookInstallStatus['agent']): void {
  if (agent === 'claude') {
    const root = getClaudeHookPluginDir(getAppEnvironment().getPath('userData'))
    enqueue('removal', () => rm(root, { recursive: true, force: true }))
  }
}
