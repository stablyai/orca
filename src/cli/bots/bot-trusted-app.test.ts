import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ORCA_AGENT_SESSION_ID_ENV } from '#shared/agent-session/lifecycle/launch/agent-session-caller-env'
import { BOTS_TRUSTED_APP_ENSURE_RUNTIME_CAPABILITY } from '#shared/bot-runtime-capabilities'
import { TRUSTED_APP_TOKEN_ENV } from '#shared/bots/bot-trusted-app'
import type { RuntimeRequestSelection } from '#shared/remote-runtime/rpc/runtime-rpc-envelope'
import { BOT_CREATE_HANDLERS } from './bot-create'
import { BOT_TRUSTED_APP_HANDLERS } from './bot-trusted-app'
import type { RuntimeClient } from '../runtime/client'

type StubCall = (
  method: string,
  params: unknown,
  options?: { requestSelection?: RuntimeRequestSelection }
) => Promise<{ result: unknown }>

function makeStubClient(call?: StubCall): RuntimeClient {
  const client = { call: call ?? vi.fn() }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: CLI handler tests only invoke client.call on the stub
  return client as unknown as RuntimeClient
}

const tempDirs: string[] = []

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

beforeEach(() => {
  vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
})

afterEach(async () => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('CLI bot trusted-app & bot ensure handlers', () => {
  it('keeps `orca bot create` without --offer refused', async () => {
    await expect(
      BOT_CREATE_HANDLERS['bot create']({
        flags: new Map<string, string | boolean>([['name', 'Direct']]),
        client: makeStubClient(),
        cwd: '/',
        json: true,
        rawArgs: []
      })
    ).rejects.toMatchObject({ code: 'invalid_argument' })
  })

  it('refuses `orca bot ensure` when token is missing or runtime lacks capability', async () => {
    vi.stubEnv(TRUSTED_APP_TOKEN_ENV, '')
    await expect(
      BOT_TRUSTED_APP_HANDLERS['bot ensure']({
        flags: new Map<string, string | boolean>([
          ['app', 'acme.studio'],
          ['external-key', 'acme:p1']
        ]),
        client: makeStubClient(),
        cwd: '/',
        json: true,
        rawArgs: []
      })
    ).rejects.toMatchObject({ code: 'invalid_argument' })

    vi.stubEnv(TRUSTED_APP_TOKEN_ENV, `orca_app_${'b'.repeat(64)}`)
    const call = async (
      _method: string,
      params: unknown,
      options?: { requestSelection?: RuntimeRequestSelection }
    ) => {
      options?.requestSelection?.paramsForStatus({ capabilities: [] })
      return { result: params }
    }
    await expect(
      BOT_TRUSTED_APP_HANDLERS['bot ensure']({
        flags: new Map<string, string | boolean>([
          ['app', 'acme.studio'],
          ['external-key', 'acme:p1']
        ]),
        client: makeStubClient(call),
        cwd: '/',
        json: true,
        rawArgs: []
      })
    ).rejects.toMatchObject({ code: 'incompatible_runtime' })
  })

  it('reads token from --app-token-file and forwards ensure params when capability is advertised', async () => {
    const dir = await makeTempDir('orca-cli-ensure-')
    const tokenFile = join(dir, 'app.token')
    const token = `orca_app_${'c'.repeat(64)}`
    await writeFile(tokenFile, `${token}\n`)
    const calls: { method: string; params: unknown }[] = []
    const call = async (
      method: string,
      params: unknown,
      options?: { requestSelection?: RuntimeRequestSelection }
    ) => {
      const selected = options?.requestSelection?.paramsForStatus({
        capabilities: [BOTS_TRUSTED_APP_ENSURE_RUNTIME_CAPABILITY]
      })
      calls.push({ method, params: selected ?? params })
      return {
        result: {
          created: true,
          bound: true,
          binding: { appId: 'acme.studio', externalKey: 'acme:p1', boundAt: 1 },
          bot: {
            id: 'bot-1',
            name: 'Director',
            agent: 'claude',
            folder: 'director',
            folderWorkspaceId: 'fw-1',
            avatar: null,
            paused: false,
            chatSessionId: 's-1'
          },
          sessionMapping: {
            botId: 'bot-1',
            botAddress: 'bot:Director',
            folderWorkspaceKey: 'folder:fw-1',
            homeChatSessionId: 's-1',
            homeChatAddress: 'orca_session_id:s-1',
            chats: [],
            workers: []
          },
          loaded: null
        }
      }
    }

    await BOT_TRUSTED_APP_HANDLERS['bot ensure']({
      flags: new Map<string, string | boolean>([
        ['app', 'acme.studio'],
        ['external-key', 'acme:p1'],
        ['app-token-file', tokenFile],
        ['preset', './orca-preset']
      ]),
      client: makeStubClient(call),
      cwd: dir,
      json: true,
      rawArgs: []
    })

    expect(calls).toEqual([
      {
        method: 'bots.trustedApps.ensureBot',
        params: expect.objectContaining({
          appId: 'acme.studio',
          appToken: token,
          externalKey: 'acme:p1',
          presetPath: join(dir, 'orca-preset')
        })
      }
    ])
  })

  it('writes minted token to --token-out-file, redacts stdout, and propagates agent session provenance', async () => {
    const dir = await makeTempDir('orca-cli-trust-')
    const outFile = join(dir, 'secret', 'acme.token')
    const minted = `orca_app_${'d'.repeat(64)}`
    vi.stubEnv(ORCA_AGENT_SESSION_ID_ENV, 'agent-session-xyz')
    const sent: unknown[] = []
    const chunks: string[] = []
    vi.spyOn(console, 'log').mockImplementation((...args) => {
      chunks.push(args.map(String).join(' '))
    })
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
      chunks.push(String(chunk))
      return true
    })
    const call = async (
      _method: string,
      params: unknown,
      options?: { requestSelection?: RuntimeRequestSelection }
    ) => {
      sent.push(
        options?.requestSelection?.paramsForStatus({
          capabilities: [BOTS_TRUSTED_APP_ENSURE_RUNTIME_CAPABILITY]
        }) ?? params
      )
      return {
        result: {
          status: 'registered',
          app: {
            appId: 'acme.studio',
            displayName: 'Acme Studio',
            allowedNamespaces: ['acme:'],
            createdAt: 1,
            updatedAt: 1
          },
          appToken: minted
        }
      }
    }

    await BOT_TRUSTED_APP_HANDLERS['bot trusted-app trust']({
      flags: new Map<string, string | boolean>([
        ['app', 'acme.studio'],
        ['name', 'Acme Studio'],
        ['confirm', '0123456789ab'],
        ['token-out-file', outFile]
      ]),
      client: makeStubClient(call),
      cwd: dir,
      json: true,
      rawArgs: []
    })

    expect(sent[0]).toMatchObject({
      appId: 'acme.studio',
      callerSessionId: 'agent-session-xyz',
      approvalFingerprint: '0123456789ab'
    })
    expect((await readFile(outFile, 'utf8')).trim()).toBe(minted)
    const stdoutText = chunks.join('')
    expect(stdoutText).not.toContain(minted)
    expect(stdoutText).toContain('tokenWrittenTo')
  })
})
