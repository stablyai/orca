import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { withAbsoluteMcpCommands } from '../acp/launch/acp-mcp-server'

const folders: string[] = []
afterEach(() => {
  vi.restoreAllMocks()
  folders.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }))
})

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  folders.push(dir)
  return dir
}

describe('a dsh chat’s MCP servers', () => {
  it('resolves extensionless absolute Windows MCP commands without altering explicit or missing ones', async () => {
    const dir = tempDir('dsh-mcp-win-abs-')
    const shimBase = join(dir, 'my-mcp')
    writeFileSync(shimBase, '#!/bin/sh\n', { mode: 0o755 })
    writeFileSync(`${shimBase}.cmd`, '@echo off\r\n')
    const explicitCmd = join(dir, 'explicit.exe')
    writeFileSync(`${explicitCmd}.cmd`, '@echo off\r\n')
    const missingAbs = join(dir, 'missing-mcp')

    const servers = [
      { name: 'shim', command: shimBase, args: [], env: [] },
      { name: 'explicit', command: explicitCmd, args: [], env: [] },
      { name: 'missing', command: missingAbs, args: [], env: [] }
    ]

    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
    const winResolved = await withAbsoluteMcpCommands(servers, { USERPROFILE: dir }, dir)
    expect(winResolved).toEqual([
      { name: 'shim', command: `${shimBase}.cmd`, args: [], env: [] },
      { name: 'explicit', command: explicitCmd, args: [], env: [] },
      { name: 'missing', command: missingAbs, args: [], env: [] }
    ])

    vi.spyOn(process, 'platform', 'get').mockReturnValue('linux')
    const posixResolved = await withAbsoluteMcpCommands(servers, { HOME: dir }, dir)
    expect(posixResolved).toEqual(servers)
  })
})
