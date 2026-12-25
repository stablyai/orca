import { execFileSync, spawnSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { antigravityChatHooksJson, copyAntigravityUserHooks } from './antigravity-chat-user-hooks'
import { getAntigravityPosixManagedCommand } from './hook-command'
import { ANTIGRAVITY_EVENTS } from './hook-events'

const folders: string[] = []
afterEach(() => {
  folders.splice(0).forEach((path) => rmSync(path, { recursive: true, force: true }))
})

function tempFolder(prefix = 'agy-user-hooks-'): string {
  const path = mkdtempSync(join(tmpdir(), prefix))
  folders.push(path)
  return path
}

type HookEntry = { command: string }
type HookGroup = {
  enabled?: boolean
  PreInvocation?: HookEntry[]
  PreToolUse?: unknown
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isHookEntry(value: unknown): value is HookEntry {
  return isRecord(value) && typeof value.command === 'string'
}

function isHookGroup(value: unknown): value is HookGroup {
  return (
    isRecord(value) &&
    (value.enabled === undefined || typeof value.enabled === 'boolean') &&
    (value.PreInvocation === undefined ||
      (Array.isArray(value.PreInvocation) && value.PreInvocation.every(isHookEntry)))
  )
}

function parseHooksJson(raw: string): Record<string, HookGroup> {
  const parsed: unknown = JSON.parse(raw)
  if (!isRecord(parsed)) {
    throw new Error('Expected hooks JSON object')
  }
  const hooks: Record<string, HookGroup> = {}
  for (const [key, value] of Object.entries(parsed)) {
    if (!isHookGroup(value)) {
      throw new Error(`Invalid hook group: ${key}`)
    }
    hooks[key] = value
  }
  return hooks
}

function readCopiedHooks(chatHome: string): Record<string, HookGroup> {
  return parseHooksJson(readFileSync(join(chatHome, 'config', 'hooks.json'), 'utf8'))
}

it.skipIf(process.platform === 'win32')(
  'runs relative, absolute and neighbour-file hooks from a space-and-apostrophe user folder',
  async () => {
    const root = tempFolder()
    const userHome = join(root, "O'Malley User")
    const userConfig = join(userHome, '.gemini', 'config')
    const chatHome = join(root, 'chat-home')
    const externalDir = join(root, 'external')
    mkdirSync(userConfig, { recursive: true })
    mkdirSync(chatHome, { recursive: true })
    mkdirSync(externalDir, { recursive: true })

    writeFileSync(join(userConfig, 'neighbour.txt'), 'from-neighbour')
    const relScript = join(userConfig, 'rel.sh')
    writeFileSync(relScript, '#!/bin/sh\necho rel-ok\n')
    chmodSync(relScript, 0o755)
    const absScript = join(externalDir, 'abs.sh')
    writeFileSync(absScript, '#!/bin/sh\nprintf "abs:%s\\n" "$(cat neighbour.txt)"\n')
    chmodSync(absScript, 0o755)

    writeFileSync(
      join(userConfig, 'hooks.json'),
      JSON.stringify({
        user: {
          PreInvocation: [
            { type: 'command', command: './rel.sh' },
            { type: 'command', command: `"${absScript}"` },
            { type: 'command', command: 'cat neighbour.txt' },
            { type: 'command', command: 'true & wait; pwd' },
            { type: 'command', command: '# only a comment' },
            { type: 'command', command: '   ' },
            { type: 'command', command: 'echo one\necho two' }
          ]
        }
      })
    )

    await copyAntigravityUserHooks(chatHome, userHome)

    const copied = readCopiedHooks(chatHome)
    const commands = (copied.user?.PreInvocation ?? []).map((entry) => entry.command)
    const runDir = join(chatHome, 'config')
    const outputs = commands
      .slice(0, 6)
      .map((command) =>
        execFileSync('/bin/sh', ['-c', command], { cwd: runDir, encoding: 'utf8' }).trim()
      )
    expect(outputs.slice(0, 3)).toEqual(['rel-ok', 'abs:from-neighbour', 'from-neighbour'])
    expect(realpathSync(outputs[3])).toBe(realpathSync(userConfig))
    expect(outputs.slice(4)).toEqual(['', ''])

    rmSync(userConfig, { recursive: true, force: true })
    const removed = spawnSync('/bin/sh', ['-c', commands[6]], { cwd: runDir, encoding: 'utf8' })
    expect(removed.status).not.toBe(0)
    expect(removed.stdout).toBe('')
  }
)

it("drops Orca's managed entries, keeps a user entry in orca-status and enabled: false, and leaves source bytes unchanged", async () => {
  const root = tempFolder()
  const userHome = join(root, 'user')
  const userConfig = join(userHome, '.gemini', 'config')
  const chatHome = join(root, 'chat-home')
  mkdirSync(userConfig, { recursive: true })
  mkdirSync(chatHome, { recursive: true })

  const sourcePath = join(userConfig, 'hooks.json')
  const managedScript = '/home/user/.orca/agent-hooks/antigravity-hook.sh'
  const rawSource = JSON.stringify(
    {
      'orca-status': {
        PreInvocation: [
          {
            type: 'command',
            command: getAntigravityPosixManagedCommand(managedScript, ANTIGRAVITY_EVENTS[0]),
            timeout: 10
          },
          {
            type: 'command',
            command: './keep-in-orca-status.sh'
          }
        ],
        PreToolUse: [
          {
            matcher: '*',
            hooks: [
              {
                type: 'command',
                command: getAntigravityPosixManagedCommand(managedScript, ANTIGRAVITY_EVENTS[2]),
                timeout: 10
              }
            ]
          }
        ]
      },
      mine: {
        enabled: false,
        PreInvocation: [{ type: 'command', command: './disabled.sh' }]
      }
    },
    null,
    2
  )
  writeFileSync(sourcePath, rawSource)
  const beforeBytes = readFileSync(sourcePath)

  await copyAntigravityUserHooks(chatHome, userHome)

  const copied = readCopiedHooks(chatHome)
  expect(copied['orca-status']?.PreInvocation).toHaveLength(1)
  expect(copied['orca-status']?.PreInvocation?.[0]?.command).toContain('./keep-in-orca-status.sh')
  expect(copied['orca-status']?.PreToolUse).toBeUndefined()
  expect(copied.mine?.enabled).toBe(false)
  expect(copied.mine?.PreInvocation?.[0]?.command).toContain('./disabled.sh')
  expect(readFileSync(sourcePath).equals(beforeBytes)).toBe(true)
})

it('updates on edit, removes on broken JSON, and removes and keeps removed after source deletion without throwing', async () => {
  const root = tempFolder()
  const userHome = join(root, 'user')
  const userConfig = join(userHome, '.gemini', 'config')
  const chatHome = join(root, 'chat-home')
  const sourcePath = join(userConfig, 'hooks.json')
  const destPath = join(chatHome, 'config', 'hooks.json')
  mkdirSync(userConfig, { recursive: true })
  mkdirSync(chatHome, { recursive: true })

  writeFileSync(sourcePath, JSON.stringify({ b: { Stop: [{ command: 'echo v1' }] } }))
  await copyAntigravityUserHooks(chatHome, userHome)
  expect(readFileSync(destPath, 'utf8')).toContain('echo v1')

  writeFileSync(sourcePath, JSON.stringify({ b: { Stop: [{ command: 'echo v2' }] } }))
  await copyAntigravityUserHooks(chatHome, userHome)
  expect(readFileSync(destPath, 'utf8')).toContain('echo v2')

  writeFileSync(sourcePath, '{broken-json')
  await expect(copyAntigravityUserHooks(chatHome, userHome)).resolves.toBeUndefined()
  expect(existsSync(destPath)).toBe(false)

  writeFileSync(sourcePath, JSON.stringify({ b: { Stop: [{ command: 'echo v3' }] } }))
  await copyAntigravityUserHooks(chatHome, userHome)
  expect(existsSync(destPath)).toBe(true)

  rmSync(sourcePath)
  await expect(copyAntigravityUserHooks(chatHome, userHome)).resolves.toBeUndefined()
  expect(existsSync(destPath)).toBe(false)
  await expect(copyAntigravityUserHooks(chatHome, userHome)).resolves.toBeUndefined()
  expect(existsSync(destPath)).toBe(false)
})

it('formats Windows commands for special folder characters and leading ~', () => {
  const folder = 'C:\\Users\\Jane & (Bo)\\.gemini\\config'
  const raw = JSON.stringify({
    win: {
      PreInvocation: [
        { command: '.\\hook.cmd' },
        { command: '~\\.gemini\\config\\hook.cmd' },
        { command: '~' },
        { command: 'node hook.js "two words"' },
        { command: '' }
      ]
    }
  })

  const parsed = parseHooksJson(antigravityChatHooksJson(raw, folder, 'win32'))
  expect(parsed.win?.PreInvocation?.map((entry) => entry.command)).toEqual([
    'cd /d C:\\Users\\Jane ^& ^(Bo^)\\.gemini\\config&& .\\hook.cmd',
    'cd /d C:\\Users\\Jane ^& ^(Bo^)\\.gemini\\config&& %USERPROFILE%\\.gemini\\config\\hook.cmd',
    'cd /d C:\\Users\\Jane ^& ^(Bo^)\\.gemini\\config&& %USERPROFILE%',
    'cd /d C:\\Users\\Jane ^& ^(Bo^)\\.gemini\\config&& node hook.js "two words"',
    ''
  ])
})
