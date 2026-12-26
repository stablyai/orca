import { execFile, spawn } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { describe, expect, it, vi } from 'vitest'
import { renderServeService } from './serve-service-unit'

const PROFILE = 'C:\\Users\\test user\\AppData\\Roaming\\orca'
const input = {
  platform: 'win32',
  homeDir: 'C:\\Users\\test user',
  systemdUnitDir: '',
  command: 'C:\\Program Files\\Orca\\resources\\bin\\orca.exe',
  userDataPath: PROFILE,
  defaultUserDataPath: PROFILE,
  path: '',
  windowsUser: 'HOST\\a&b'
} as const

describe('the Windows serve task', () => {
  it('escapes the user in its XML and quotes the paths its script hands to cmd.exe', () => {
    const spec = renderServeService(input)
    if (spec.manager !== 'schtasks') {
      throw new Error('expected a Task Scheduler task')
    }
    expect(spec.content).toContain('<UserId>HOST\\a&amp;b</UserId>')
    expect(spec.launchScript.content.split('\r\n')).toContain(
      `call "C:\\Program Files\\Orca\\resources\\bin\\orca.exe" serve --supervise --no-pairing > "%LOG%" 2>&1`
    )
    expect(spec.launchScript.content.split('\r\n')).toContain(
      `set "LOG=${PROFILE}\\serve-service\\OrcaServe-7434471b.log"`
    )
  })

  // Only cmd.exe on Windows refuses to reopen a file another process was redirected into.
  it.runIf(process.platform === 'win32')(
    'still starts the server while an earlier process holds its log open',
    async () => {
      const profile = await mkdtemp(join(tmpdir(), 'orca-serve-log-'))
      const command = join(profile, 'server.cmd')
      await writeFile(command, '@echo off\r\necho started %1\r\n')
      const spec = renderServeService({ ...input, command, userDataPath: profile })
      if (spec.manager !== 'schtasks') {
        throw new Error('expected a Task Scheduler task')
      }
      const logs = join(profile, 'serve-service')
      await mkdir(logs)
      await writeFile(spec.launchScript.path, spec.launchScript.content)
      const held = join(logs, `${spec.name}.log`)
      const holder = spawn('cmd.exe', ['/d', '/c', `ping -n 30 127.0.0.1 > "${held}"`], {
        windowsVerbatimArguments: true
      })
      try {
        await vi.waitFor(async () => expect(await readFile(held, 'utf8')).not.toBe(''), 10_000)
        await promisify(execFile)('cmd.exe', ['/d', '/c', spec.launchScript.path])
        expect(await readFile(join(logs, `${spec.name}.2.log`), 'utf8')).toContain('started serve')
      } finally {
        await promisify(execFile)('taskkill', ['/pid', String(holder.pid), '/t', '/f'])
        await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
      }
    },
    30_000
  )

  it('refuses a value cmd.exe would read as something else', () => {
    for (const unsafe of [
      { userDataPath: 'C:\\%TEMP%\\orca' },
      { pairingAddress: 'a" & calc' },
      { command: 'C:\\a^b\\orca.exe' }
    ]) {
      expect(() => renderServeService({ ...input, ...unsafe })).toThrow("the Windows task's script")
    }
  })
})
