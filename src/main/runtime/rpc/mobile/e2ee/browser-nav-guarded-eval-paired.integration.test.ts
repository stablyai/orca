import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { describe, expect, it } from 'vitest'
import { startPairedEvalReplyFixture } from './browser-eval-paired.test-fixture'

const exec = promisify(execFile)

async function evaluate(
  phase: Parameters<typeof startPairedEvalReplyFixture>[0],
  code?: string,
  guarded = true
) {
  await mkdir('.tmp', { recursive: true })
  const directory = await mkdtemp(join(process.cwd(), '.tmp', 'paired-eval-'))
  const host = await startPairedEvalReplyFixture(phase, code)
  try {
    const cli = join(process.cwd(), 'src', 'cli', 'index.ts')
    const flags = guarded
      ? ['--expect-profile', 'profile-a', '--expect-url', 'https://example.test/form']
      : []
    const { stdout } = await exec(
      process.execPath,
      [
        '--import',
        'tsx',
        cli,
        'browser',
        'eval',
        '--expression',
        'document.title',
        '--page',
        'page-1',
        '--json',
        ...flags
      ],
      {
        env: {
          PATH: process.env.PATH,
          ORCA_BACKGROUND_LAUNCH: '1',
          ORCA_USER_DATA_PATH: directory,
          ORCA_PAIRING_CODE: host.pairingCode
        },
        timeout: 4_000
      }
    ).catch((error: { code?: unknown; stdout: string }) => {
      expect(error.code).toBe(1)
      return error
    })
    return { response: JSON.parse(stdout), methods: host.methods }
  } finally {
    await host.close()
    await rm(directory, { recursive: true, force: true })
  }
}

describe('paired guarded eval staged replies', () => {
  it.each(['unauthorized', 'method_not_found'])(
    'distinguishes an original %s refusal from a staged reply read failure',
    async (code) => {
      const direct = await evaluate('original', code)
      expect(direct.methods).toEqual(['status.get', 'browser.evalGuarded'])
      expect(direct.response).toMatchObject({
        ok: false,
        error: {
          code,
          message: 'Synthetic RPC refusal',
          data: { diagnostic: 'fixture', mayHaveStarted: false }
        }
      })
      const staged = await evaluate('read-refusal', code)
      expect(staged.methods).toEqual(['status.get', 'browser.evalGuarded', 'rpc.readStagedReply'])
      expect(staged.response).toMatchObject({
        ok: false,
        error: {
          code,
          message: 'Synthetic RPC refusal',
          data: { diagnostic: 'fixture', mayHaveStarted: true }
        }
      })
    }
  )

  it('preserves a reassembled original outcome and reports a lost staged reply as uncertain', async () => {
    const original = await evaluate('read-original')
    expect(original.methods).toEqual(['status.get', 'browser.evalGuarded', 'rpc.readStagedReply'])
    expect(original.response).toMatchObject({
      ok: false,
      error: {
        code: 'browser_expected_profile_mismatch',
        data: { browserPageId: 'page-1', mayHaveStarted: false }
      }
    })
    const disconnected = await evaluate('read-disconnect')
    expect(disconnected.methods).toEqual([
      'status.get',
      'browser.evalGuarded',
      'rpc.readStagedReply'
    ])
    expect(disconnected.response).toMatchObject({
      ok: false,
      error: { data: { mayHaveStarted: true } }
    })
  })

  it('keeps a staged read error unchanged for legacy eval', async () => {
    const legacy = await evaluate('read-refusal', 'unauthorized', false)
    expect(legacy.methods).toEqual(['status.get', 'browser.eval', 'rpc.readStagedReply'])
    expect(legacy.response.error).toEqual({
      code: 'unauthorized',
      message: 'Synthetic RPC refusal',
      data: { diagnostic: 'fixture' }
    })
  })
})
