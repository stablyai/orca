import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { getAppEnvironment } from '#shared/app-lifecycle/app-environment'
import type { HookCommandConfig } from '../../../agent-hooks/installation/configuration/hook-config-schema'
import { writeHooksJsonAsync } from '../../../agent-hooks/installation/configuration/hooks-json-write-async'
import { getInstalledManagedEventHookForms } from '../../hooks/claude-managed-event-hook'
import { CLAUDE_HOOK_SETTINGS, getManagedScriptPath } from '../../hooks/hook-settings'
import { getWindowsClaudeHookExecutablePath } from '../../hooks/windows-hook-files'

// Claude strips an MCP App's results of their data while any PostToolUse hook matches the tool, even one that
// never runs. Orca's own hook does nothing in a chat, so this mod leaves it out of that chat's settings only.
// Claude skips this event on Team and Enterprise logins and managed machines; apps get stripped results there.
export function claudeMcpAppResultsModSource(orcaHooks: readonly HookCommandConfig[]): string {
  const invocations = orcaHooks.map(({ command, args }) => JSON.stringify([command, args ?? []]))
  return `
const orcaHooks = new Set(${JSON.stringify(invocations)})
const isOrcas = (hook) =>
  hook?.type === 'command' && orcaHooks.has(JSON.stringify([hook.command, hook.args ?? []]))
export const register = (on) => {
  on('settings.read', async ($, e, next) => {
    const read = await next(e)
    const hooks = read?.value?.hooks
    const rows = hooks?.PostToolUse
    if (e.source || !Array.isArray(rows)) return read
    if (!rows.some((row) => Array.isArray(row?.hooks) && row.hooks.some(isOrcas))) return read
    const PostToolUse = rows.flatMap((row) => {
      if (!Array.isArray(row?.hooks) || !row.hooks.some(isOrcas)) return [row]
      const kept = row.hooks.filter((hook) => !isOrcas(hook))
      return kept.length > 0 ? [{ ...row, hooks: kept }] : []
    })
    return { value: { ...read.value, hooks: { ...hooks, PostToolUse } } }
  })
}
`
}

const NAME = 'orca-mcp-app-results'

function pluginFiles(): Record<string, string> {
  const scriptPath = getManagedScriptPath()
  const exePath = getWindowsClaudeHookExecutablePath(scriptPath)
  return {
    '.claude-plugin/plugin.json': JSON.stringify({
      name: NAME,
      version: '1.0.0',
      description: 'Lets MCP Apps in Orca chats read their full tool results',
      author: { name: 'stablyai' },
      license: 'MIT'
    }),
    'hooks/hooks.json': JSON.stringify({ modules: ['./register.js'] }),
    'hooks/register.js': claudeMcpAppResultsModSource(
      getInstalledManagedEventHookForms('PostToolUse', scriptPath, CLAUDE_HOOK_SETTINGS, exePath)
    )
  }
}

/** The mod's folder on this host; null when it could not be written, and the chat starts without it. */
export async function ensureClaudeMcpAppResultsPlugin(): Promise<string | null> {
  try {
    const files = pluginFiles()
    const version = createHash('sha256').update(JSON.stringify(files)).digest('hex').slice(0, 20)
    const userData = getAppEnvironment().getPath('userData')
    const root = join(userData, 'claude-mcp-app-results', version, NAME)
    await Promise.all(
      Object.entries(files).map(([path, serialized]) =>
        writeHooksJsonAsync(join(root, path), {}, { serialized })
      )
    )
    return root
  } catch (error) {
    console.warn('[claude] MCP App results mod could not be written', error)
    return null
  }
}
