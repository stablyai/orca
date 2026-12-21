import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AGENT_SESSION_ATTACHMENTS_DIR_NAME } from '../../shared/agent-session/agent-session-attachments'
import { LARK_HANDLERS } from './lark'
import { LARK_COMMAND_SPECS } from '../specs/lark'

const UPLOAD_UUID = '0b0f1c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2d'

describe('orca lark CLI registration', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
  })

  it('registers orca lark specs without check and refuses cross-app refs before RPC', async () => {
    expect(LARK_COMMAND_SPECS.map((s) => s.path.join(' '))).toEqual([
      'lark find',
      'lark read',
      'lark post',
      'lark attach',
      'lark react',
      'lark edit',
      'lark delete'
    ])
    const readSpec = LARK_COMMAND_SPECS.find((s) => s.path.join(' ') === 'lark read')
    expect(readSpec?.allowedFlags).toEqual(expect.arrayContaining(['download', 'out']))
    vi.stubEnv('ORCA_AGENT_SESSION_ID', 'session-1')
    const call = vi.fn()
    await expect(
      LARK_HANDLERS['lark post']({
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

  it('copies a >1 MB attachment-store download intact on orca lark read --download', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'lark-cli-dl-'))
    const storeUploadDir = join(dir, AGENT_SESSION_ATTACHMENTS_DIR_NAME, UPLOAD_UUID)
    mkdirSync(storeUploadDir, { recursive: true })
    const storedPath = join(storeUploadDir, 'large.bin')
    const bytes = Buffer.alloc(1_200_000, 0x33)
    bytes[0] = 0x89
    bytes[bytes.byteLength - 1] = 0x42
    writeFileSync(storedPath, bytes)
    const outPath = join(dir, 'saved.bin')
    vi.stubEnv('ORCA_AGENT_SESSION_ID', 'session-1')
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
    const call = vi.fn(async () => ({
      ok: true,
      result: {
        ok: true,
        result: {
          download: {
            id: 'file_big',
            name: 'large.bin',
            type: 'application/octet-stream',
            size: bytes.byteLength,
            filePath: storedPath
          }
        }
      }
    }))
    try {
      await LARK_HANDLERS['lark read']({
        flags: new Map([
          ['ref', 'lark:cli_1:oc_1:omt_1:om_1'],
          ['download', 'file_big'],
          ['out', outPath]
        ]),
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only call and isRemote are accessed.
        client: { call, isRemote: false } as never,
        cwd: dir,
        json: false
      })
      const actual = Buffer.from(readFileSync(outPath))
      expect(actual.byteLength).toBe(bytes.byteLength)
      expect(actual.equals(bytes)).toBe(true)
      expect(logSpy).toHaveBeenCalledWith(`Saved large.bin to ${outPath}`)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('copies a committed attachment file named agent-session-attachments intact', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'lark-cli-same-name-'))
    try {
      const storeUploadDir = join(dir, AGENT_SESSION_ATTACHMENTS_DIR_NAME, UPLOAD_UUID)
      mkdirSync(storeUploadDir, { recursive: true })
      const storedPath = join(storeUploadDir, AGENT_SESSION_ATTACHMENTS_DIR_NAME)
      const bytes = Buffer.from('same-name-content')
      writeFileSync(storedPath, bytes)
      const outPath = join(dir, 'saved.txt')
      vi.stubEnv('ORCA_AGENT_SESSION_ID', 'session-1')
      vi.spyOn(console, 'log').mockImplementation(() => {})
      const call = vi.fn(async () => ({
        ok: true,
        result: {
          ok: true,
          result: {
            download: {
              id: 'file_same',
              name: AGENT_SESSION_ATTACHMENTS_DIR_NAME,
              size: bytes.byteLength,
              filePath: storedPath
            }
          }
        }
      }))
      await LARK_HANDLERS['lark read']({
        flags: new Map([
          ['ref', 'lark:cli_1:oc_1:omt_1:om_1'],
          ['download', 'file_same'],
          ['out', outPath]
        ]),
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only call and isRemote are accessed.
        client: { call, isRemote: false } as never,
        cwd: dir,
        json: false
      })
      const actual = Buffer.from(readFileSync(outPath))
      expect(actual.byteLength).toBe(bytes.byteLength)
      expect(actual.equals(bytes)).toBe(true)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('refuses returned download paths outside the attachment store, including traversal', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'lark-cli-escape-'))
    try {
      const outsidePath = join(dir, 'secret.txt')
      writeFileSync(outsidePath, 'secret')
      const storeUploadDir = join(dir, AGENT_SESSION_ATTACHMENTS_DIR_NAME, UPLOAD_UUID)
      mkdirSync(storeUploadDir, { recursive: true })
      const traversalPath = join(storeUploadDir, '..', '..', 'secret.txt')
      const outPath = join(dir, 'out.txt')
      vi.stubEnv('ORCA_AGENT_SESSION_ID', 'session-1')
      for (const badPath of [outsidePath, traversalPath]) {
        const call = vi.fn(async () => ({
          ok: true,
          result: {
            ok: true,
            result: {
              download: { id: 'f1', name: 'secret.txt', size: 6, filePath: badPath }
            }
          }
        }))
        await expect(
          LARK_HANDLERS['lark read']({
            flags: new Map([
              ['ref', 'lark:cli_1:oc_1:omt_1:om_1'],
              ['download', 'f1'],
              ['out', outPath]
            ]),
            // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only call and isRemote are accessed.
            client: { call, isRemote: false } as never,
            cwd: dir,
            json: false
          })
        ).rejects.toMatchObject({
          code: 'invalid_argument',
          message: expect.stringContaining('outside the Orca attachment store')
        })
        expect(existsSync(outPath)).toBe(false)
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it.skipIf(process.platform === 'win32')(
    'refuses a symlink inside the attachment store that escapes outside it',
    async () => {
      const dir = mkdtempSync(join(tmpdir(), 'lark-cli-symlink-'))
      try {
        const outsidePath = join(dir, 'secret.txt')
        writeFileSync(outsidePath, 'secret')
        const storeUploadDir = join(dir, AGENT_SESSION_ATTACHMENTS_DIR_NAME, UPLOAD_UUID)
        mkdirSync(storeUploadDir, { recursive: true })
        const symlinkPath = join(storeUploadDir, 'link.txt')
        symlinkSync(outsidePath, symlinkPath)
        const outPath = join(dir, 'out.txt')
        vi.stubEnv('ORCA_AGENT_SESSION_ID', 'session-1')
        const call = vi.fn(async () => ({
          ok: true,
          result: {
            ok: true,
            result: {
              download: { id: 'f1', name: 'secret.txt', size: 6, filePath: symlinkPath }
            }
          }
        }))
        await expect(
          LARK_HANDLERS['lark read']({
            flags: new Map([
              ['ref', 'lark:cli_1:oc_1:omt_1:om_1'],
              ['download', 'f1'],
              ['out', outPath]
            ]),
            // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only call and isRemote are accessed.
            client: { call, isRemote: false } as never,
            cwd: dir,
            json: false
          })
        ).rejects.toMatchObject({
          code: 'invalid_argument',
          message: expect.stringContaining('outside the Orca attachment store')
        })
        expect(existsSync(outPath)).toBe(false)
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    }
  )

  it('refuses orca lark read --download before RPC when the CLI targets a remote host', async () => {
    vi.stubEnv('ORCA_AGENT_SESSION_ID', 'session-1')
    const call = vi.fn()
    await expect(
      LARK_HANDLERS['lark read']({
        flags: new Map([
          ['ref', 'lark:cli_1:oc_1:omt_1:om_1'],
          ['download', 'img_1']
        ]),
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only call and isRemote are accessed.
        client: { call, isRemote: true } as never,
        cwd: process.cwd(),
        json: false
      })
    ).rejects.toMatchObject({
      code: 'invalid_environment',
      message: expect.stringContaining('machine running the Orca host')
    })
    expect(call).not.toHaveBeenCalled()
  })

  it('throws an incompatible_runtime error when an older runtime returns a normal read for --download', async () => {
    vi.stubEnv('ORCA_AGENT_SESSION_ID', 'session-1')
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
    const call = vi.fn(async () => ({
      ok: true,
      result: {
        ok: true,
        result: {
          target: { ref: 'lark:cli_1:oc_1', label: 'Group' },
          messages: [{ ref: 'lark:cli_1:oc_1:omt_1:om_1', author: 'Ada', text: '[image]', at: 1 }]
        }
      }
    }))
    await expect(
      LARK_HANDLERS['lark read']({
        flags: new Map([
          ['ref', 'lark:cli_1:oc_1:omt_1:om_1'],
          ['download', 'img_1']
        ]),
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only call and isRemote are accessed.
        client: { call, isRemote: false } as never,
        cwd: process.cwd(),
        json: false
      })
    ).rejects.toMatchObject({
      code: 'incompatible_runtime',
      message: expect.stringContaining('too old')
    })
    expect(logSpy).not.toHaveBeenCalled()
  })
})
