import type * as FsModule from 'node:fs'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const diskFull = vi.hoisted(() => ({ on: false }))

// A full disk lets part of the bytes land, then fails the write.
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof FsModule>()
  const writeFileSync: typeof actual.writeFileSync = (file, data, options) => {
    if (diskFull.on && typeof data === 'string' && data.includes('[hooks]')) {
      actual.writeFileSync(file, data.slice(0, 16), options)
      throw Object.assign(new Error('no space left on device'), { code: 'ENOSPC' })
    }
    actual.writeFileSync(file, data, options)
  }
  return { ...actual, default: { ...actual, writeFileSync }, writeFileSync }
})

import { jcodeHookService } from './hook-service'
import { getJcodeManagedScriptPath } from './hook-settings'

describe('jcode hook install', () => {
  let home = ''
  const env = { ...process.env }

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'orca-jcode-hooks-'))
    mkdirSync(join(home, '.jcode'))
    Object.assign(process.env, { HOME: home, USERPROFILE: home, JCODE_HOME: join(home, '.jcode') })
  })

  afterEach(() => {
    diskFull.on = false
    process.env = { ...env }
    rmSync(home, { recursive: true, force: true })
  })

  it('reports hooks gone after removal even though the owned script file remains', () => {
    expect(jcodeHookService.install().managedHooksPresent).toBe(true)

    const status = jcodeHookService.remove()

    // The script is deleted later with ~/.orca/agent-hooks; only live config entries count here.
    expect(existsSync(getJcodeManagedScriptPath())).toBe(true)
    expect(status.managedHooksPresent).toBe(false)
    expect(status.state).toBe('not_installed')
  })

  it('keeps the user config.toml whole when the rewrite fails partway', () => {
    const configPath = join(home, '.jcode', 'config.toml')
    const userConfig = '[provider]\napi_key = "sk-user"\n\n[hooks]\nturn_end = ["my-gate"]\n'
    writeFileSync(configPath, userConfig)
    diskFull.on = true

    expect(() => jcodeHookService.install()).toThrow('no space left on device')

    expect(readFileSync(configPath, 'utf-8')).toBe(userConfig)
    expect(readdirSync(join(home, '.jcode'))).toEqual(['config.toml'])
  })
})
