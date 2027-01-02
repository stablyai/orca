import { EventEmitter } from 'node:events'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runProcess } from '@orca/process-host'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { AgentHookEventPayload } from '../../shared/agent-hook-listener/listener-event'
import { ClaudePermissionHookHolds } from '../agent-hooks/server/claude/claude-permission-hook-hold'
import { respondWithClaudeProfileMemoryPermission } from '../agent-hooks/tool-events/agent-tool-plugin-hooks'
import { wrapPosixClaudeDecisionPost } from './hooks/claude-hook-decision-script'
import {
  CLAUDE_MEMORY_PERMISSION_ALLOW,
  CLAUDE_MEMORY_PERMISSION_DECISION,
  claudeProfileMemoryPermissionAllow,
  type ClaudeMemoryPermissionRoots
} from './claude-profile-memory-permission'

const FIXTURES = mkdtempSync(join(tmpdir(), 'orca-claude-memory-permission-'))
const HOME = join(FIXTURES, 'home')
const PROFILE = join(HOME, 'Library/Application Support/orca/claude-profiles/work/home')
const ROOTS: ClaudeMemoryPermissionRoots = { homeDir: HOME, profileHomes: [PROFILE] }
const HEADER = { 'x-orca-hook-decision': CLAUDE_MEMORY_PERMISSION_DECISION }
const ALLOW = {
  hookSpecificOutput: {
    hookEventName: 'PermissionRequest',
    decision: { behavior: 'allow' }
  }
}

beforeAll(() => {
  mkdirSync(join(HOME, '.claude', 'projects'), { recursive: true })
  mkdirSync(PROFILE, { recursive: true })
  symlinkSync(
    join(HOME, '.claude', 'projects'),
    join(PROFILE, 'projects'),
    process.platform === 'win32' ? 'junction' : 'dir'
  )
})

afterAll(() => {
  rmSync(FIXTURES, { recursive: true, force: true })
})

function post(hook: Record<string, unknown>) {
  return { paneKey: 'tab-1:0', payload: JSON.stringify(hook) }
}

function allow(filePath: string, tool = 'Write', event = 'PermissionRequest') {
  return claudeProfileMemoryPermissionAllow(
    'claude',
    post({ hook_event_name: event, tool_name: tool, tool_input: { file_path: filePath } }),
    HEADER,
    ROOTS
  )
}

describe('claudeProfileMemoryPermissionAllow', () => {
  it('allows a profile memory file and the shared ~/.claude path it resolves to', async () => {
    const profile = join(PROFILE, 'projects/-repo/memory/note.md')
    const shared = join(HOME, '.claude/projects/-repo/memory/note.md')
    expect(JSON.parse((await allow(profile)) ?? 'null')).toEqual(ALLOW)
    expect(JSON.parse((await allow(shared, 'Edit')) ?? 'null')).toEqual(ALLOW)
    expect(JSON.parse((await allow(shared, 'MultiEdit')) ?? 'null')).toEqual(ALLOW)
  })

  it('allows a path that normalizes back inside the memory directory', async () => {
    const memory = join(HOME, '.claude', 'projects', '-repo', 'memory')
    mkdirSync(join(memory, 'sub'), { recursive: true })
    const nested = `${memory}/sub/../note.md`
    expect(JSON.parse((await allow(nested)) ?? 'null')).toEqual(ALLOW)
  })

  it.skipIf(process.platform === 'win32')(
    'keeps POSIX backslashes inside one filename component',
    async () => {
      const memory = join(HOME, '.claude', 'projects', '-repo', 'memory')
      const directory = join(memory, 'a\\b\\c\\d')
      mkdirSync(directory, { recursive: true })
      expect(await allow(`${directory}/../../../../settings.json`)).toBeNull()
    }
  )

  it('rejects directory symlinks that redirect a memory write outside its tree', async () => {
    const memory = join(HOME, '.claude', 'projects', '-repo', 'memory')
    const outside = join(FIXTURES, 'outside')
    mkdirSync(memory, { recursive: true })
    mkdirSync(outside, { recursive: true })
    symlinkSync(outside, join(memory, 'linked'), process.platform === 'win32' ? 'junction' : 'dir')

    expect(await allow(join(memory, 'linked', 'secret.md'))).toBeNull()
    expect(await allow(`${memory}/linked/../note.md`)).toBeNull()
  })

  it.skipIf(process.platform === 'win32')(
    'rejects file symlinks that redirect a memory write outside its tree',
    async () => {
      const memory = join(HOME, '.claude', 'projects', '-repo', 'memory')
      const outsideFile = join(FIXTURES, 'outside', 'secret.md')
      mkdirSync(memory, { recursive: true })
      mkdirSync(join(FIXTURES, 'outside'), { recursive: true })
      writeFileSync(outsideFile, 'private')
      symlinkSync(outsideFile, join(memory, 'file-link.md'), 'file')

      expect(await allow(join(memory, 'file-link.md'))).toBeNull()
    }
  )

  it('does not allow other tools, events, homes, or paths that leave memory', async () => {
    const shared = join(HOME, '.claude/projects/-repo/memory/note.md')
    expect(await allow(shared, 'Bash')).toBeNull()
    expect(await allow(shared, 'Write', 'PreToolUse')).toBeNull()
    expect(await allow(join(HOME, '.claude/projects/-repo/session.jsonl'))).toBeNull()
    expect(await allow(join(HOME, '.claude/projects/-repo/memory'))).toBeNull()
    expect(
      await allow('/tmp/orca/claude-profiles/work/home/projects/-repo/memory/note.md')
    ).toBeNull()
    expect(await allow(join(HOME, '.claude/projects/-repo/memory/../../secrets.md'))).toBeNull()
    expect(await allow('/Users/other/.claude/projects/-repo/memory/note.md')).toBeNull()
    expect(await allow(join(PROFILE, 'projects/-repo/memory/../../secrets.md'))).toBeNull()
    await expect(
      claudeProfileMemoryPermissionAllow(
        'claude',
        post({
          hook_event_name: 'PermissionRequest',
          tool_name: 'Write',
          tool_input: { file_path: shared }
        }),
        { 'x-orca-hook-decision': 'claude-pre-tool-use-v1' },
        ROOTS
      )
    ).resolves.toBeNull()
    await expect(
      claudeProfileMemoryPermissionAllow(
        'codex',
        post({
          hook_event_name: 'PermissionRequest',
          tool_name: 'Write',
          tool_input: { file_path: shared }
        }),
        HEADER,
        ROOTS
      )
    ).resolves.toBeNull()
  })

  it('answers an allowed memory write before a permission hold', async () => {
    const res = { writeHead: vi.fn(), end: vi.fn() }
    const originalHome = process.env.HOME
    const originalUserProfile = process.env.USERPROFILE
    vi.stubEnv('HOME', HOME)
    vi.stubEnv('USERPROFILE', HOME)
    let answered: boolean
    try {
      const file = join(HOME, '.claude/projects/-repo/memory/note.md')
      answered = await respondWithClaudeProfileMemoryPermission(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the responder calls only writeHead and end.
        res as unknown as ServerResponse,
        'claude',
        post({
          hook_event_name: 'PermissionRequest',
          tool_name: 'Write',
          tool_input: { file_path: file }
        }),
        HEADER
      )
    } finally {
      vi.stubEnv('HOME', originalHome)
      vi.stubEnv('USERPROFILE', originalUserProfile)
    }
    expect(answered).toBe(true)
    expect(res.writeHead).toHaveBeenCalledWith(200, { 'content-type': 'application/json' })
    expect(JSON.parse(String(res.end.mock.calls[0]?.[0]))).toEqual(ALLOW)
  })

  it.skipIf(process.platform === 'win32')(
    'passes immediate memory allows and held permission replies for the memory decision header',
    async () => {
      const runReply = async (reply: string): Promise<string> => {
        const script = [
          `orca_hook_decides=${CLAUDE_MEMORY_PERMISSION_DECISION}`,
          'orca_hook_answer=',
          'orca_hook_reply=',
          ...wrapPosixClaudeDecisionPost(['printf "%s" "$ORCA_TEST_REPLY"', '']),
          'printf "%s" "${orca_hook_answer-}"'
        ].join('\n')
        const result = await runProcess({
          program: '/bin/sh',
          args: ['-c', script],
          env: { PATH: '/usr/bin:/bin', ORCA_TEST_REPLY: reply },
          timeoutMs: 5_000
        })
        return result.stdout
      }

      const denied = JSON.stringify({
        hookSpecificOutput: {
          hookEventName: 'PermissionRequest',
          decision: { behavior: 'deny', message: 'Denied by the coordinator.' }
        }
      })
      expect(await runReply(CLAUDE_MEMORY_PERMISSION_ALLOW)).toBe(CLAUDE_MEMORY_PERMISSION_ALLOW)
      expect(await runReply(denied)).toBe(denied)
    }
  )

  it('keeps the normal permission hold for a rejected memory-looking path', async () => {
    const file = join(FIXTURES, 'outside', 'projects', '-repo', 'memory', 'note.md')
    mkdirSync(join(FIXTURES, 'outside', 'projects', '-repo', 'memory'), { recursive: true })
    expect(await allow(file)).toBeNull()

    const request = { headers: HEADER, setTimeout: vi.fn() }
    const response = Object.assign(new EventEmitter(), {
      writableEnded: false,
      destroyed: false,
      writableFinished: false,
      writeHead: vi.fn(),
      end: vi.fn()
    })
    const event = {
      paneKey: 'tab-1:0',
      connectionId: null,
      hookEventName: 'PermissionRequest',
      payload: {}
    }
    const admit = vi.fn((hold: { openChannel: () => unknown }) => {
      hold.openChannel()
      return true
    })
    const holds = new ClaudePermissionHookHolds()
    holds.set({ admit, observe: vi.fn() })
    const kept = holds.hold(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the hold calls only headers and setTimeout.
      request as unknown as IncomingMessage,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the hold calls only response state and HTTP methods.
      response as unknown as ServerResponse,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the event fixture supplies each field read by the hold.
      event as AgentHookEventPayload
    )
    expect(kept).toBe(true)
    expect(admit).toHaveBeenCalledOnce()
    holds.drain()
    expect(response.writeHead).toHaveBeenCalledWith(200, { 'content-type': 'application/json' })
    expect(response.end).toHaveBeenCalledWith('{}')
  })
})
