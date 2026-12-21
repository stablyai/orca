import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AGENT_SESSION_ATTACHMENTS_DIR_NAME } from '../../shared/agent-session/agent-session-attachments'
import { TELEGRAM_HANDLERS } from './telegram'
import { TELEGRAM_COMMAND_SPECS } from '../specs/telegram'

const UPLOAD_UUID = '1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f'

describe('orca telegram CLI registration', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
  })

  it('registers find, read, and post, allows bare find, and refuses cross-app refs before RPC', async () => {
    expect(TELEGRAM_COMMAND_SPECS.map((s) => s.path.join(' '))).toEqual([
      'telegram find',
      'telegram read',
      'telegram post'
    ])
    const readSpec = TELEGRAM_COMMAND_SPECS.find((s) => s.path.join(' ') === 'telegram read')
    expect(readSpec?.allowedFlags).toEqual(expect.arrayContaining(['download', 'out']))
    vi.stubEnv('ORCA_AGENT_SESSION_ID', 'session-1')
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const call = vi.fn(async () => ({
      ok: true,
      result: {
        ok: true,
        result: { matches: [{ ref: 'telegram:777001:5001', label: 'Maya (owner)' }] }
      }
    }))

    await TELEGRAM_HANDLERS['telegram find']({
      flags: new Map(),
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only call is accessed.
      client: { call } as never,
      cwd: process.cwd(),
      json: false
    })
    expect(call).toHaveBeenCalledWith(
      'connector.act',
      expect.objectContaining({
        sessionId: 'session-1',
        source: 'telegram',
        verb: 'find',
        args: {}
      }),
      expect.anything()
    )

    call.mockClear()
    await expect(
      TELEGRAM_HANDLERS['telegram post']({
        flags: new Map([
          ['ref', 'slack:T1:C1'],
          ['text', 'wrong app']
        ]),
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only call is accessed.
        client: { call } as never,
        cwd: process.cwd(),
        json: false
      })
    ).rejects.toMatchObject({
      code: 'wrong_source',
      message: expect.stringContaining('Nothing sent.')
    })
    expect(call).not.toHaveBeenCalled()
  })

  it('saves an attachment-store download on orca telegram read --download', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'telegram-cli-dl-'))
    const storeUploadDir = join(dir, AGENT_SESSION_ATTACHMENTS_DIR_NAME, UPLOAD_UUID)
    mkdirSync(storeUploadDir, { recursive: true })
    const storedPath = join(storeUploadDir, 'photo-100.png')
    const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4])
    writeFileSync(storedPath, bytes)
    const outPath = join(dir, 'saved.png')
    vi.stubEnv('ORCA_AGENT_SESSION_ID', 'session-1')
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
    const call = vi.fn(async () => ({
      ok: true,
      result: {
        ok: true,
        result: {
          download: {
            id: 'AQAD_photo_1',
            name: 'photo-100.png',
            type: 'image/png',
            size: bytes.byteLength,
            filePath: storedPath
          }
        }
      }
    }))
    try {
      await TELEGRAM_HANDLERS['telegram read']({
        flags: new Map([
          ['ref', 'telegram:777001:-1009001:100'],
          ['download', 'AQAD_photo_1'],
          ['out', outPath]
        ]),
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only call and isRemote are accessed.
        client: { call, isRemote: false } as never,
        cwd: dir,
        json: false
      })
      expect(Buffer.from(readFileSync(outPath)).equals(bytes)).toBe(true)
      expect(logSpy).toHaveBeenCalledWith(`Saved photo-100.png to ${outPath}`)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('refuses remote hosts before RPC and returns the update-Orca error against an older running app', async () => {
    vi.stubEnv('ORCA_AGENT_SESSION_ID', 'session-1')
    const remoteCall = vi.fn()
    await expect(
      TELEGRAM_HANDLERS['telegram read']({
        flags: new Map([
          ['ref', 'telegram:777001:-1009001:100'],
          ['download', 'AQAD_photo_1']
        ]),
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only call and isRemote are accessed.
        client: { call: remoteCall, isRemote: true } as never,
        cwd: process.cwd(),
        json: false
      })
    ).rejects.toMatchObject({
      code: 'invalid_environment',
      message: expect.stringContaining('machine running the Orca host')
    })
    expect(remoteCall).not.toHaveBeenCalled()

    // An older running Orca app rejects `verb: 'read'` on Telegram with refusal: 'unsupported'.
    const oldAppCall = vi.fn(async () => ({
      ok: true,
      result: {
        ok: false,
        refusal: 'unsupported',
        message: 'Telegram does not support `read`. Nothing sent.'
      }
    }))
    await expect(
      TELEGRAM_HANDLERS['telegram read']({
        flags: new Map([
          ['ref', 'telegram:777001:-1009001:100'],
          ['download', 'AQAD_photo_1']
        ]),
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only call and isRemote are accessed.
        client: { call: oldAppCall, isRemote: false } as never,
        cwd: process.cwd(),
        json: false
      })
    ).rejects.toMatchObject({
      code: 'incompatible_runtime',
      message:
        'The running Orca app is too old for `orca telegram read --download`; update Orca and try again.'
    })
  })
})
