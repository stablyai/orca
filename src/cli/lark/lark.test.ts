import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AGENT_SESSION_ATTACHMENTS_DIR_NAME } from '#shared/agent-session/agent-session-attachments'
import { LARK_HANDLERS } from './lark'

const UPLOAD_UUID = '0b0f1c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2d'

describe('orca lark CLI registration', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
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

  it('sends no file from a paired computer, as the host would open its own at that path', async () => {
    vi.stubEnv('ORCA_AGENT_SESSION_ID', 'session-1')
    const call = vi.fn()
    await expect(
      LARK_HANDLERS['lark attach']({
        flags: new Map([
          ['ref', 'lark:cli_1:oc_1'],
          ['file', __filename]
        ]),
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only call and isRemote are accessed.
        client: { call, isRemote: true } as never,
        cwd: __dirname,
        json: false
      })
    ).rejects.toMatchObject({ code: 'invalid_environment' })
    expect(call).not.toHaveBeenCalled()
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

  it('prints mentions results in orca lark post --json and human output', async () => {
    vi.stubEnv('ORCA_AGENT_SESSION_ID', 'session-1')
    const mentions = {
      rendered: { count: 1, ids: ['ou_sam'] },
      degraded: {
        count: 1,
        ids: ['ou_out'],
        reasons: [{ id: 'ou_out', reason: 'not_in_chat' as const }]
      }
    }
    const call = vi.fn(async () => ({
      ok: true,
      result: {
        ok: true,
        result: {
          target: { ref: 'lark:cli_1:oc_1::om_1', label: 'Release Room' },
          mentions
        }
      }
    }))
    const printed: string[] = []
    vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
      printed.push(args.map(String).join(' '))
    })
    const run = (json: boolean) =>
      LARK_HANDLERS['lark post']({
        flags: new Map([
          ['ref', 'lark:cli_1:oc_1'],
          ['text', 'hi <@ou_sam> <@ou_out>']
        ]),
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only call and isRemote are accessed.
        client: { call, isRemote: false } as never,
        cwd: process.cwd(),
        json
      })

    await run(true)
    const parsed: unknown = JSON.parse(printed.at(-1) ?? '{}')
    expect(parsed).toMatchObject({ result: { mentions } })

    printed.length = 0
    await run(false)
    expect(printed.join('\n')).toContain(
      'Mentions: 1 rendered; 1 degraded (ou_out: not in this chat).'
    )
  })

  it('keeps the mentions result on a members_unavailable refusal error', async () => {
    vi.stubEnv('ORCA_AGENT_SESSION_ID', 'session-1')
    const mentions = {
      rendered: { count: 0, ids: [] },
      degraded: {
        count: 1,
        ids: ['ou_missing'],
        reasons: [{ id: 'ou_missing', reason: 'members_unavailable' as const }]
      }
    }
    const call = vi.fn(async () => ({
      ok: true,
      result: {
        ok: false,
        refusal: 'members_unavailable',
        message: 'member list unavailable. Nothing sent.',
        data: { mentions }
      }
    }))
    await expect(
      LARK_HANDLERS['lark post']({
        flags: new Map([
          ['ref', 'lark:cli_1:oc_1'],
          ['text', 'hi <@ou_missing>']
        ]),
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only call and isRemote are accessed.
        client: { call, isRemote: false } as never,
        cwd: process.cwd(),
        json: true
      })
    ).rejects.toMatchObject({ code: 'members_unavailable', data: { mentions } })
  })
})
