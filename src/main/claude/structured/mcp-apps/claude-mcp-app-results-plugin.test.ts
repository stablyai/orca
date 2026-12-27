import { expect, it } from 'vitest'
import { CLAUDE_MCP_APP_RESULTS_MOD_SOURCE } from './claude-mcp-app-results-plugin'

type Read = (
  $: unknown,
  e: { source?: string },
  next: () => Promise<{ value: unknown }>
) => Promise<{ value: unknown }>

it("leaves only Orca's PostToolUse hook out of a chat, and keeps every hook of the person", async () => {
  const { register } = await import(
    /* @vite-ignore */ `data:text/javascript,${encodeURIComponent(CLAUDE_MCP_APP_RESULTS_MOD_SOURCE)}`
  )
  const reads: Read[] = []
  register((_event: string, hook: Read) => reads.push(hook))
  const own = { type: 'command', command: '/usr/local/bin/check-result.sh' }
  const orca = { type: 'command', command: '/home/u/.orca/agent-hooks/claude-hook.sh' }
  const windowsOrca = {
    type: 'command',
    command: 'C:\\Users\\u\\.orca\\agent-hooks\\orca-agent-hook.exe',
    args: ['claude']
  }
  const files = {
    permissions: { deny: ['mcp__player__play'] },
    hooks: {
      PreToolUse: [{ matcher: '*', hooks: [orca] }],
      PostToolUse: [
        { matcher: '*', hooks: [orca] },
        { matcher: '*', hooks: [windowsOrca] },
        { matcher: 'mcp__.*', hooks: [own, orca] },
        { matcher: 'Bash', hooks: [own] }
      ]
    }
  }

  await expect(reads[0]({}, {}, async () => ({ value: files }))).resolves.toEqual({
    value: {
      permissions: files.permissions,
      hooks: {
        PreToolUse: files.hooks.PreToolUse,
        PostToolUse: [
          { matcher: 'mcp__.*', hooks: [own] },
          { matcher: 'Bash', hooks: [own] }
        ]
      }
    }
  })
})
