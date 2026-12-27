import { join } from 'node:path'
import { getAppEnvironment } from '#shared/app-lifecycle/app-environment'
import { CLAUDE_MANAGED_HOOK_COMMAND_PATTERN } from '#shared/agent-hook-listener/providers/claude/claude-hook-plugin'
import { writeHooksJsonAsync } from '../../../agent-hooks/installation/configuration/hooks-json-write-async'

// Claude strips an MCP App's results of their data while any PostToolUse hook matches the tool, even one that
// never runs. Orca's own hook does nothing in a chat, so this mod leaves it out of that chat's settings only.
export const CLAUDE_MCP_APP_RESULTS_MOD_SOURCE = `
const orcaHook = new RegExp(${JSON.stringify(CLAUDE_MANAGED_HOOK_COMMAND_PATTERN)})
export const register = (on) => {
  on('settings.read', async ($, e, next) => {
    const read = await next(e)
    const hooks = read?.value?.hooks
    if (e.source || !Array.isArray(hooks?.PostToolUse)) return read
    const PostToolUse = hooks.PostToolUse.flatMap((row) => {
      const kept = (row.hooks ?? []).filter((hook) => !orcaHook.test(JSON.stringify(hook)))
      return kept.length > 0 ? [{ ...row, hooks: kept }] : []
    })
    return { value: { ...read.value, hooks: { ...hooks, PostToolUse } } }
  })
}
`

const NAME = 'orca-mcp-app-results'
const FILES = {
  '.claude-plugin/plugin.json': JSON.stringify({
    name: NAME,
    version: '1.0.0',
    description: 'Lets MCP Apps in Orca chats read their full tool results',
    author: { name: 'stablyai' },
    license: 'MIT'
  }),
  'hooks/hooks.json': JSON.stringify({ modules: ['./register.js'] }),
  'hooks/register.js': CLAUDE_MCP_APP_RESULTS_MOD_SOURCE
}

/** The mod's folder on this host; null when it could not be written, and the chat starts without it. */
export async function ensureClaudeMcpAppResultsPlugin(): Promise<string | null> {
  try {
    const root = join(getAppEnvironment().getPath('userData'), 'claude-mcp-app-results', NAME)
    await Promise.all(
      Object.entries(FILES).map(([path, serialized]) =>
        writeHooksJsonAsync(join(root, path), {}, { serialized })
      )
    )
    return root
  } catch (error) {
    console.warn('[claude] MCP App results mod could not be written', error)
    return null
  }
}
