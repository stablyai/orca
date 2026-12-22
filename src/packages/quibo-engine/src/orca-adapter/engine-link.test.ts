import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { EngineError, type Actor } from '../contracts'
import {
  actorToOrcaCaller,
  createInMemoryOrcaTransport,
  createLocalSocketOrcaTransport,
  createOrcaBridgeService,
  normalizeAccountSnapshots,
  resolveOrcadLinkConfig
} from './index'

const OWNER: Actor = {
  kind: 'person',
  memberId: 'omar',
  machineId: null,
  role: 'owner'
}

const VIEWER: Actor = {
  kind: 'doctor',
  memberId: null,
  machineId: null,
  role: 'viewer'
}

const tempDirs: string[] = []

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe('resolveOrcadLinkConfig', () => {
  it('is disabled by default when no flag is set', () => {
    expect(resolveOrcadLinkConfig({}, {})).toBeNull()
  })

  it('resolves qb-personal active config from env vars', () => {
    const cfg = resolveOrcadLinkConfig(
      {},
      {
        QUIBO_ORCAD_LINK_ENABLED: '1',
        ORCA_PROFILE_ID: 'qb-personal',
        QUIBO_ORCAD_ENDPOINT: 'ws://127.0.0.1:17742',
        QUIBO_ORCAD_USER_DATA_PATH: '/tmp/qb-personal'
      }
    )
    expect(cfg).toMatchObject({
      enabled: true,
      orgId: 'quibo-personal',
      profileId: 'qb-personal',
      endpoint: 'ws://127.0.0.1:17742',
      userDataPath: '/tmp/qb-personal',
      mode: 'active',
      transport: 'local-socket'
    })
  })

  it('maps machine actors by role (owner -> owner, cloud-runner -> bot-worker)', () => {
    expect(
      actorToOrcaCaller(
        { kind: 'machine', memberId: 'm1', machineId: 'mac1', role: 'owner' },
        'quibo-personal'
      )
    ).toMatchObject({ role: 'owner', source: 'engine', orgId: 'quibo-personal' })
    expect(
      actorToOrcaCaller(
        { kind: 'machine', memberId: null, machineId: 'r1', role: 'cloud-runner' },
        'quibo-personal'
      )
    ).toMatchObject({ role: 'bot-worker', source: 'engine', orgId: 'quibo-personal' })
  })

  it('forces lh-prod into watch-only mode even if active is requested', () => {
    const cfg = resolveOrcadLinkConfig(
      {
        orcadLink: {
          enabled: true,
          profileId: 'lh-prod',
          mode: 'active'
        }
      },
      {}
    )
    expect(cfg?.profileId).toBe('lh-prod')
    expect(cfg?.mode).toBe('watch-only')
  })
})

describe('createOrcaBridgeService', () => {
  const clock = { now: () => new Date('2026-12-22T02:00:00.000Z') }

  it('reports disabled status and refuses calls when flag is off', async () => {
    const service = createOrcaBridgeService(
      { config: { dsn: '', host: '127.0.0.1', port: 7741, runner: 'fake', options: {} }, clock },
      { env: {} }
    )
    const status = await service.status(OWNER)
    expect(status.enabled).toBe(false)
    expect(status.readOnly).toBe(true)
    await expect(service.listAutomations(OWNER)).rejects.toMatchObject({
      code: 'invalid'
    })
  })

  it('supports create, read quota, list, and delete on qb-personal through the #398 adapter', async () => {
    const { transport, state } = createInMemoryOrcaTransport()
    const audits: unknown[] = []
    const service = createOrcaBridgeService(
      {
        config: {
          dsn: '',
          host: '127.0.0.1',
          port: 7741,
          runner: 'fake',
          options: {
            orcadLink: {
              enabled: true,
              profileId: 'qb-personal',
              endpoint: 'ws://127.0.0.1:17742',
              userDataPath: '/tmp/qb-personal'
            }
          }
        },
        clock
      },
      {
        transport,
        env: { ORCA_CLOUD_DISABLED: '1' },
        onAudit: (entry) => audits.push(entry)
      }
    )

    const status = await service.status(OWNER)
    expect(status).toMatchObject({
      enabled: true,
      profileId: 'qb-personal',
      endpoint: 'ws://127.0.0.1:17742',
      mode: 'active',
      readOnly: false,
      cloudDisabled: true
    })

    const created = (await service.createAutomation(OWNER, {
      id: 'smoke-auto-1',
      name: 'Smoke Automation',
      schedule: '0 9 * * *',
      enabled: false
    })) as { id: string; name: string }
    expect(created.id).toBe('smoke-auto-1')

    const listed = await service.listAutomations(OWNER)
    expect(listed).toHaveLength(1)

    const quota = await service.readQuota(OWNER, 'ticket')
    expect(quota.orgId).toBe('quibo-personal')
    expect(quota.evaluation.allowed).toBe(true)

    await service.deleteAutomation(OWNER, 'smoke-auto-1')
    expect(await service.listAutomations(OWNER)).toHaveLength(0)

    await expect(service.createBot(VIEWER, { name: 'forbidden-bot' })).rejects.toMatchObject({
      code: 'forbidden'
    })

    expect(state.calls.every((call) => call.profileId === 'qb-personal')).toBe(true)
    expect(audits.length).toBeGreaterThanOrEqual(5)
  })

  it('enforces strict read-only mode on lh-prod while allowing reads and quota checks', async () => {
    const { transport } = createInMemoryOrcaTransport()
    const service = createOrcaBridgeService(
      {
        config: {
          dsn: '',
          host: '127.0.0.1',
          port: 7742,
          runner: 'fake',
          options: {
            orcadLink: {
              enabled: true,
              profileId: 'lh-prod',
              endpoint: 'ws://127.0.0.1:17741',
              userDataPath: '/tmp/lh-prod'
            }
          }
        },
        clock
      },
      { transport, env: { ORCA_CLOUD_DISABLED: '1' } }
    )

    const status = await service.status(OWNER)
    expect(status.mode).toBe('watch-only')
    expect(status.readOnly).toBe(true)

    expect(await service.listBots(OWNER)).toEqual([])
    expect(await service.listAutomations(OWNER)).toEqual([])
    const quota = await service.readQuota(OWNER)
    expect(quota.orgId).toBe('learning-heroes')

    for (const op of [
      () => service.createBot(OWNER, { name: 'nope' }),
      () => service.deleteBot(OWNER, 'b1'),
      () => service.createAutomation(OWNER, { name: 'nope', schedule: '* * * * *' }),
      () => service.deleteAutomation(OWNER, 'a1')
    ]) {
      await expect(op()).rejects.toThrow(EngineError)
      await expect(op()).rejects.toMatchObject({ code: 'forbidden' })
    }
  })

  it('normalizes orcad provider-keyed accounts.listData snapshots', () => {
    const snapshots = normalizeAccountSnapshots({
      opencode: {
        activeAccountId: 'oc-1',
        accounts: [{ id: 'oc-1', weeklyUsedPct: 42 }]
      },
      devin: {
        activeAccountId: null,
        accounts: [{ id: 'dv-1', weeklyPercent: 10 }]
      }
    })
    expect(snapshots).toEqual([
      {
        accountId: 'oc-1',
        active: true,
        weeklyUsedPct: 42,
        fiveHourUsedPct: undefined,
        resetAt: undefined
      },
      {
        accountId: 'dv-1',
        active: false,
        weeklyUsedPct: 10,
        fiveHourUsedPct: undefined,
        resetAt: undefined
      }
    ])
  })
})

describe('createLocalSocketOrcaTransport', () => {
  it('communicates with a local NDJSON Unix socket using orca-runtime.json metadata', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'quibo-orcad-sock-'))
    fs.chmodSync(dir, 0o700)
    tempDirs.push(dir)
    const sockPath = path.join(dir, 'orcad.sock')
    const token = 'test-local-token'

    fs.writeFileSync(
      path.join(dir, 'orca-runtime.json'),
      JSON.stringify({
        runtimeId: 'rt-1',
        pid: process.pid,
        authToken: token,
        transports: [
          { kind: 'unix', endpoint: sockPath },
          { kind: 'websocket', endpoint: 'ws://127.0.0.1:17742' }
        ]
      }),
      { mode: 0o600 }
    )

    const server = net.createServer((socket) => {
      let buf = ''
      socket.on('data', (chunk) => {
        buf += chunk.toString('utf8')
        const idx = buf.indexOf('\n')
        if (idx === -1) {
          return
        }
        const req = JSON.parse(buf.slice(0, idx)) as {
          id: string
          method: string
          authToken: string
        }
        if (req.authToken !== token) {
          socket.write(
            `${JSON.stringify({ id: req.id, ok: false, error: { code: 'unauthorized', message: 'bad token' } })}\n`
          )
          return
        }
        socket.write(`${JSON.stringify({ type: 'keepalive' })}\n`)
        socket.write(
          `${JSON.stringify({ id: req.id, ok: true, result: { automations: [{ id: 'a1' }] } })}\n`
        )
      })
    })

    await new Promise<void>((resolve) => server.listen(sockPath, resolve))
    fs.chmodSync(sockPath, 0o600)

    try {
      const transport = createLocalSocketOrcaTransport({
        userDataPathForProfile: () => dir,
        expectedEndpointForProfile: () => 'ws://127.0.0.1:17742',
        timeoutMs: 3000
      })

      const result = await transport.call<{ automations: { id: string }[] }>({
        profileId: 'qb-personal',
        method: 'automation.list',
        params: {}
      })
      expect(result.automations).toEqual([{ id: 'a1' }])

      const mismatched = createLocalSocketOrcaTransport({
        userDataPathForProfile: () => dir,
        expectedEndpointForProfile: () => 'ws://127.0.0.1:17741',
        timeoutMs: 3000
      })
      await expect(
        mismatched.call({
          profileId: 'lh-prod',
          method: 'automation.list',
          params: {}
        })
      ).rejects.toMatchObject({ code: 'TRANSPORT_ERROR' })
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })
})
