import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { getRuntimeMetadataPath } from '../../shared/remote-runtime/bootstrap/runtime-bootstrap'
import { runCliMain } from '../cli-main'

type TestGroup = {
  id: string
  name: string
  revision: number
  members: { botId: string; sessionId: string }[]
}

it('renames bots and manages bot groups over the runtime socket', async () => {
  const profile = await mkdtemp(join(tmpdir(), 'orca-bot-group-'))
  const windows = process.platform === 'win32'
  const endpoint = windows
    ? `\\\\.\\pipe\\orca-bot-group-${randomUUID()}`
    : join(profile, 'runtime.sock')
  const runtimeId = 'bot-group-test-runtime'
  const bots = [
    { id: 'bot-1', name: 'Scout', agent: 'claude' },
    { id: 'bot-2', name: 'Docs', agent: 'claude' }
  ]
  const groups: TestGroup[] = []
  const requests: { method: string; params?: Record<string, unknown> }[] = []
  const server = createServer((socket) => {
    socket.setEncoding('utf8')
    let input = ''
    socket.on('data', (chunk: string) => {
      input += chunk
      if (!input.endsWith('\n')) {
        return
      }
      const request: { id: string; method: string; params?: Record<string, unknown> } =
        JSON.parse(input)
      input = ''
      requests.push({ method: request.method, params: request.params })
      const meta = { id: request.id, _meta: { runtimeId } }
      const reply = (result: unknown) => {
        socket.end(`${JSON.stringify({ ...meta, ok: true, result })}\n`)
      }
      const params = request.params ?? {}
      if (request.method === 'bots.list') {
        reply({ bots, threadReplies: false })
        return
      }
      if (request.method === 'bots.groups.list') {
        reply({ groups })
        return
      }
      if (request.method === 'bots.update' && params.botId === 'bot-1') {
        const updates = params.updates as { name?: string }
        if (updates.name) {
          bots[0]!.name = updates.name
        }
        reply({ bot: bots[0] })
        return
      }
      if (request.method === 'bots.groups.create') {
        const group: TestGroup = {
          id: 'group-1',
          name: params.name as string,
          revision: 1,
          members: (params.botIds as string[]).map((botId) => ({
            botId,
            sessionId: `seat-${botId}`
          }))
        }
        groups.push(group)
        reply({ group })
        return
      }
      if (request.method === 'bots.groups.update') {
        const group = groups.find((entry) => entry.id === params.groupId)!
        if (group.revision !== params.revision) {
          socket.end(
            `${JSON.stringify({ ...meta, ok: false, error: { code: 'invalid_argument', message: 'Group changed' } })}\n`
          )
          return
        }
        if (params.name) {
          group.name = params.name as string
        }
        if (params.botIds) {
          group.members = (params.botIds as string[]).map((botId) => ({
            botId,
            sessionId: `seat-${botId}`
          }))
        }
        group.revision += 1
        reply({ group })
        return
      }
      if (request.method === 'bots.groups.delete') {
        groups.splice(
          groups.findIndex((entry) => entry.id === params.groupId),
          1
        )
        reply({ deleted: true })
        return
      }
      socket.end(
        `${JSON.stringify({ ...meta, ok: false, error: { code: 'internal_error', message: 'Unexpected method' } })}\n`
      )
    })
  })
  const originalExitCode = process.exitCode
  const output = vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.stubEnv('ORCA_USER_DATA_PATH', profile)
  vi.stubEnv('ORCA_SESSION_TOOL_TOKEN', undefined)
  vi.stubEnv('ORCA_TERMINAL_HANDLE', undefined)
  try {
    server.listen(endpoint)
    await once(server, 'listening')
    await writeFile(
      getRuntimeMetadataPath(profile),
      JSON.stringify({
        runtimeId,
        pid: process.pid,
        authToken: 'fixture',
        startedAt: 1,
        transports: [{ kind: windows ? 'named-pipe' : 'unix', endpoint }]
      }),
      { mode: 0o600 }
    )
    const run = async (...args: string[]) => {
      process.exitCode = undefined
      await runCliMain(['bot', ...args, '--environment', 'local', '--json'], profile)
      return JSON.parse(output.mock.lastCall![0])
    }
    const renamed = await run('rename', 'Scout', '--name', 'Release Scout')
    expect(renamed).toMatchObject({
      ok: true,
      result: { bot: { id: 'bot-1', name: 'Release Scout' } }
    })

    const created = await run('group', 'create', 'Release Crew', '--bot', 'Release Scout')
    expect(created).toMatchObject({ ok: true, result: { group: { name: 'Release Crew' } } })
    expect(groups[0]?.members.map((member) => member.botId)).toEqual(['bot-1'])

    const added = await run('group', 'add', 'Release Crew', '--bot', 'docs')
    expect(added).toMatchObject({ ok: true, result: { group: { revision: 2 } } })
    expect(groups[0]?.members.map((member) => member.botId)).toEqual(['bot-1', 'bot-2'])

    const again = await run('group', 'add', 'Release Crew', '--bot', 'docs')
    expect(again).toMatchObject({ ok: false, error: { code: 'invalid_argument' } })

    const removed = await run('group', 'remove', 'Release Crew', '--bot', 'docs')
    expect(removed).toMatchObject({ ok: true, result: { group: { revision: 3 } } })
    expect(groups[0]?.members.map((member) => member.botId)).toEqual(['bot-1'])

    const groupRenamed = await run('group', 'rename', 'Release Crew', '--name', 'Release Team')
    expect(groupRenamed).toMatchObject({ ok: true, result: { group: { name: 'Release Team' } } })

    const listed = await run('group', 'list')
    expect(listed).toMatchObject({ ok: true, result: { groups: [{ name: 'Release Team' }] } })

    const deleted = await run('group', 'delete', 'Release Team')
    expect(deleted).toMatchObject({ ok: true, result: { deleted: true } })
    expect(groups).toHaveLength(0)
    expect(requests.some((entry) => entry.method === 'bots.groups.update')).toBe(true)
  } finally {
    process.exitCode = originalExitCode
    output.mockRestore()
    vi.unstubAllEnvs()
    await new Promise<void>((resolve) => server.close(() => resolve()))
    await rm(profile, { recursive: true, force: true })
  }
})
