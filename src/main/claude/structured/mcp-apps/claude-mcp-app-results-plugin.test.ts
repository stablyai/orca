import { expect, it } from 'vitest'
import { claudeMcpAppResultsModSource } from './claude-mcp-app-results-plugin'

type Read = (
  $: unknown,
  e: { source?: string },
  next: () => Promise<{ value: unknown }>
) => Promise<{ value: unknown }>

it("leaves only Orca's PostToolUse hook out of a chat, and keeps every hook of the person", async () => {
  const command = '/home/u/.orca/agent-hooks/claude-hook.sh'
  const exe = 'C:\\Users\\u\\.orca\\agent-hooks\\orca-agent-hook.exe'
  const orca = { type: 'command', command, timeout: 10 }
  const windowsOrca = { type: 'command', command: exe, args: ['claude'] }
  const source = claudeMcpAppResultsModSource([
    { type: 'command', command },
    { type: 'command', command: exe, args: ['claude'] }
  ])
  const { register } = await import(
    /* @vite-ignore */ `data:text/javascript,${encodeURIComponent(source)}`
  )
  const reads: Read[] = []
  register((_event: string, hook: Read) => reads.push(hook))
  const own = [
    { type: 'command', command: `/usr/local/bin/check-result.sh; ${command}` },
    { type: 'command', command: exe, args: ['my-wrapper'] },
    { type: 'prompt', prompt: `Did ${command} run?` }
  ]
  const kept = [null, { matcher: '*', hooks: 'not a list' }, { matcher: 'Bash', hooks: own }]
  const files = {
    permissions: { deny: ['mcp__player__play'] },
    hooks: {
      PreToolUse: [{ matcher: '*', hooks: [orca] }],
      PostToolUse: [
        { matcher: '*', hooks: [orca] },
        { matcher: '*', hooks: [windowsOrca] },
        { matcher: 'mcp__.*', hooks: [...own, orca] },
        ...kept
      ]
    }
  }

  await expect(reads[0]({}, {}, async () => ({ value: files }))).resolves.toEqual({
    value: {
      permissions: files.permissions,
      hooks: {
        PreToolUse: files.hooks.PreToolUse,
        PostToolUse: [{ matcher: 'mcp__.*', hooks: own }, ...kept]
      }
    }
  })
  const untouched = { value: { hooks: { PostToolUse: kept } } }
  await expect(reads[0]({}, {}, async () => untouched)).resolves.toBe(untouched)
})
