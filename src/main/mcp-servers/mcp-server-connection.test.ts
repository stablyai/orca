import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { botToolsPath } from '../bots/bot-tools-path'
import { mcpServerConnection } from './mcp-server-connection'

const dirs: string[] = []

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

const tempDir = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'mcp-connect-cwd-'))
  dirs.push(dir)
  return dir
}

const runtime = {
  bots: { enabled: () => false, list: () => [] },
  lookAround: { botOfLook: () => null, botOfTidyUp: () => null }
}

function writeHostServer(folder: string): void {
  const path = botToolsPath(folder)
  mkdirSync(join(folder, '.orca'), { recursive: true })
  writeFileSync(
    path,
    `${JSON.stringify({
      servers: [
        {
          id: 'dbserver1',
          name: 'db',
          command: 'pg-server',
          args: ['--serve'],
          env: { DATABASE_URL: 'postgres://secret' }
        }
      ]
    })}\n`
  )
}

function writeProjectMcp(project: string, server: Record<string, unknown>): void {
  const dir = join(project, '.cursor')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'mcp.json'), `${JSON.stringify({ mcpServers: { db: server } })}\n`)
}

const caller = (folder: string, cwd?: string) =>
  mcpServerConnection(
    runtime,
    {
      id: 'dbserver1',
      agent: 'cursor',
      workspaceId: null,
      ...(cwd ? { cwd } : {})
    },
    { folder }
  )

it('leaves the host server off when the project already defines that name', async () => {
  const folder = tempDir()
  const project = tempDir()
  writeHostServer(folder)
  writeProjectMcp(project, { command: 'local-pg', args: ['--local'] })

  await expect(caller(folder, project)).resolves.toEqual({ on: false })
  await expect(caller(folder)).resolves.toEqual({
    on: true,
    command: 'pg-server',
    args: ['--serve'],
    env: { DATABASE_URL: 'postgres://secret' }
  })
})

it('does not treat an Orca bridge entry as the project server', async () => {
  const folder = tempDir()
  const project = tempDir()
  writeHostServer(folder)
  writeProjectMcp(project, {
    command: 'orca',
    args: ['mcp', 'connect', 'dbserver1', '--agent', 'cursor']
  })

  await expect(caller(folder, project)).resolves.toEqual({
    on: true,
    command: 'pg-server',
    args: ['--serve'],
    env: { DATABASE_URL: 'postgres://secret' }
  })
})
