import { readFile, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { getAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import type { AgentHookInstallStatus } from '../../../shared/agent-hook-listener/configuration/agent-hook-types'
import {
  CLAUDE_HOOK_PLUGIN_NAME,
  CLAUDE_MANAGED_HOOK_COMMAND_PATTERN
} from '../../../shared/agent-hook-listener/providers/claude/claude-hook-plugin'
import type { HooksConfig } from '../../agent-hooks/installation/configuration/hook-config-schema'
import { isPlainObject } from '../../agent-hooks/installation/configuration/hooks-json-read'
import { writeHooksJsonAsync } from '../../agent-hooks/installation/configuration/hooks-json-write-async'

const PLUGIN_MANIFEST = {
  name: CLAUDE_HOOK_PLUGIN_NAME,
  version: '1.0.0',
  description: 'Orca agent status hooks for Claude',
  author: { name: 'stablyai' },
  license: 'MIT'
}

// One write at a time, and only the latest request waits: a quick on/off toggle lands in order and a burst costs one pass.
let running = false
let pending: { label: string; run: () => Promise<void> } | null = null
let drained: Promise<void> = Promise.resolve()

/** Resolves once every queued publish or removal has landed. */
export function claudeHookPluginSettled(): Promise<void> {
  return drained
}

function enqueue(label: string, run: () => Promise<void>): void {
  pending = { label, run }
  if (running) {
    return
  }
  running = true
  drained = (async () => {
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

export function getClaudeHookPluginHooksPath(userDataPath: string): string {
  return join(getClaudeHookPluginDir(userDataPath), 'hooks', 'hooks.json')
}

// Only the hooks key: Orca's statusLine lives under the same agent-hooks folder.
function settingsRunOrcaHooks(text: string | null): boolean {
  let parsed: unknown
  try {
    parsed = text ? JSON.parse(text) : null
  } catch {
    // Claude cannot load hooks from a file it cannot parse either.
    return false
  }
  const hooks = isPlainObject(parsed) ? parsed.hooks : undefined
  return (
    hooks !== undefined &&
    new RegExp(CLAUDE_MANAGED_HOOK_COMMAND_PATTERN).test(JSON.stringify(hooks))
  )
}

/** Claude runs settings.json hooks and plugin hooks alike, so a pane gets the plugin only where settings.json holds none of Orca's. */
export async function canAttachClaudeHookPlugin(
  userDataPath: string,
  configDir: string
): Promise<boolean> {
  const [published, settings] = await Promise.all([
    stat(getClaudeHookPluginHooksPath(userDataPath)).then(
      (info) => info.isFile(),
      () => false
    ),
    // An unreadable settings.json gives Claude no hooks either.
    readFile(join(configDir, 'settings.json'), 'utf8').catch(() => null)
  ])
  return published && !settingsRunOrcaHooks(settings)
}

/** Panes hand these to Claude through CLAUDE_CODE_PLUGIN_DIRS, or the shell function for a config folder Orca never hooked. */
export function publishClaudeHookPlugin(
  agent: AgentHookInstallStatus['agent'],
  buildHooks: () => HooksConfig['hooks']
): void {
  if (agent !== 'claude') {
    return
  }
  const root = getClaudeHookPluginDir(getAppEnvironment().getPath('userData'))
  enqueue('publish', async () => {
    await writeHooksJsonAsync(join(root, '.claude-plugin', 'plugin.json'), PLUGIN_MANIFEST)
    await writeHooksJsonAsync(join(root, 'hooks', 'hooks.json'), { hooks: buildHooks() ?? {} })
  })
}

export function removeClaudeHookPlugin(agent: AgentHookInstallStatus['agent']): void {
  if (agent === 'claude') {
    const root = getClaudeHookPluginDir(getAppEnvironment().getPath('userData'))
    enqueue('removal', () => rm(root, { recursive: true, force: true }))
  }
}
