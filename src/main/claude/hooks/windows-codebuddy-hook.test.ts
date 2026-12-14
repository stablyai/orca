import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync, symlinkSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { expect, it } from 'vitest'
import { getManagedScript } from './hook-script'
import { getWindowsClaudeHookFileStatus, installWindowsClaudeHookFiles } from './windows-hook-files'

it.skipIf(process.platform !== 'win32')(
  'delivers a CodeBuddy event from a Unicode runtime path without native helper or stdin EOF',
  async () => {
    const directory = mkdtempSync(join(tmpdir(), 'orca-codebuddy hook-'))
    const launcher = join(directory, 'codebuddy-hook.cmd')
    const configStatus = {
      agent: 'codebuddy' as const,
      state: 'installed' as const,
      configPath: join(directory, 'settings.json'),
      managedHooksPresent: true,
      detail: null
    }
    const posts: { path: string | undefined; payload: string | null }[] = []
    const server = createServer((request, response) => {
      let body = ''
      request.setEncoding('utf8')
      request.on('data', (chunk: string) => {
        body += chunk
      })
      request.on('end', () => {
        posts.push({ path: request.url, payload: new URLSearchParams(body).get('payload') })
        response.end('{}')
      })
    })
    try {
      const runtimeDirectory = join(directory, 'Zoë 中文')
      symlinkSync(dirname(process.execPath), runtimeDirectory, 'junction')
      const runtime = join(runtimeDirectory, basename(process.execPath))
      const script = getManagedScript('local', { source: 'codebuddy', windowsRuntimePath: runtime })
      installWindowsClaudeHookFiles(launcher, script, true)
      expect(getWindowsClaudeHookFileStatus(configStatus, launcher, false).state).toBe('installed')
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
      const address = server.address()
      if (!address || typeof address === 'string') {
        throw new Error('Missing loopback listener')
      }
      const child = spawn(process.env.ComSpec ?? 'cmd.exe', ['/d', '/s', '/c', `""${launcher}""`], {
        env: {
          ...process.env,
          CLAUDE_JOB_DIR: '',
          ORCA_AGENT_HOOK_ENDPOINT: '',
          ORCA_AGENT_HOOK_PORT: String(address.port),
          ORCA_AGENT_HOOK_TOKEN: 'fixture',
          ORCA_PANE_KEY: 'fixture'
        },
        windowsHide: true,
        windowsVerbatimArguments: true
      })
      let reply = ''
      child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
        reply += chunk
      })
      child.stdin.on('error', () => {})
      const complete = new Promise<number | null>((resolve, reject) => {
        child.once('close', resolve)
        child.once('error', reject)
      })
      const timer = setTimeout(() => {
        child.stdin.end()
        child.kill()
      }, 8000)
      const payload = '{"hook_event_name":"UserPromptSubmit","prompt":"fixture"}'
      try {
        child.stdin.write(payload)
        expect(await complete).toBe(0)
        expect(reply.trim()).toBe('{}')
        expect(posts).toEqual([{ path: '/hook/codebuddy', payload }])
      } finally {
        clearTimeout(timer)
        child.stdin.destroy()
      }
      rmSync(join(directory, 'codebuddy-hook-post.cjs'))
      expect(getWindowsClaudeHookFileStatus(configStatus, launcher, false).state).toBe('partial')
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
      rmSync(directory, { recursive: true, force: true })
    }
  },
  12_000
)
