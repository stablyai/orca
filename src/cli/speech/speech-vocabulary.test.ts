import { afterEach, describe, expect, it, vi } from 'vitest'
import type { DictationVocabularySnapshot } from '#shared/speech/dictation/dictation-vocabulary-types'
import { SPEECH_COMMAND_SPECS } from '../specs/speech'
import { formatDictationVocabulary, handleSpeechVocabulary, SPEECH_HANDLERS } from './speech'
import { RuntimeClientError, RuntimeRpcFailureError } from '../runtime/connection/types'
import type { HandlerContext } from '../dispatch/dispatch'

function makeClient(
  call: HandlerContext['client']['call']
): Pick<HandlerContext['client'], 'call' | 'isRemote' | 'userDataPath'> {
  return {
    call,
    isRemote: false,
    userDataPath: '/tmp'
  }
}

describe('orca speech vocabulary CLI', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('registers speech vocabulary spec and handler with worktree and limit flags', () => {
    const spec = SPEECH_COMMAND_SPECS.find((item) => item.path.join(' ') === 'speech vocabulary')
    expect(spec).toBeDefined()
    expect(spec?.allowedFlags).toContain('worktree')
    expect(spec?.allowedFlags).toContain('limit')
    expect(SPEECH_HANDLERS['speech vocabulary']).toBeTypeOf('function')
  })

  it('rejects invalid --limit values before calling the host RPC', async () => {
    const call = vi.fn()
    for (const badLimit of ['0', '-5', 'abc', '999']) {
      await expect(
        handleSpeechVocabulary({
          flags: new Map([['limit', badLimit]]),
          json: false,
          client: makeClient(call)
        })
      ).rejects.toMatchObject({
        code: 'invalid_argument'
      })
    }
    expect(call).not.toHaveBeenCalled()
  })

  it('outputs structured JSON for an opted-in worktree and omits worktree when defaulted to active', async () => {
    const snapshot: DictationVocabularySnapshot = {
      schemaVersion: 1,
      worktreeId: 'repo-1::/worktrees/main',
      repoId: 'repo-1',
      revision: 'abcdef1234567890',
      generatedAt: '2027-01-01T00:00:00.000Z',
      expiresAt: '2027-01-01T00:05:00.000Z',
      shared: true,
      entries: [{ term: 'PitchLimit', aliases: ['pitch limit'], source: 'workspace' }]
    }
    const call = vi
      .fn()
      .mockResolvedValue({ ok: true, result: snapshot, _meta: { runtimeId: 'r' } })
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})

    await handleSpeechVocabulary({
      flags: new Map([['limit', '50']]),
      json: true,
      client: makeClient(call)
    })

    expect(call).toHaveBeenCalledWith('speech.dictation.vocabulary', { limit: 50 })
    expect(logSpy).toHaveBeenCalledTimes(1)
    const printed: { result: DictationVocabularySnapshot } = JSON.parse(
      String(logSpy.mock.calls[0]?.[0])
    )
    expect(printed.result).toEqual(snapshot)
  })

  it('prints clear opt-in guidance in text mode when repository sharing is disabled', () => {
    const output = formatDictationVocabulary({
      schemaVersion: 1,
      worktreeId: 'repo-1::/worktrees/main',
      repoId: 'repo-1',
      revision: '0000000000000000',
      generatedAt: '2027-01-01T00:00:00.000Z',
      expiresAt: '2027-01-01T00:05:00.000Z',
      shared: false,
      entries: []
    })

    expect(output).toContain('Project Settings')
  })

  it('maps method_not_found to incompatible_runtime', async () => {
    const call = vi.fn().mockRejectedValue(
      new RuntimeRpcFailureError({
        id: '1',
        ok: false,
        error: { code: 'method_not_found', message: 'Unknown method' },
        _meta: { runtimeId: 'r' }
      })
    )

    const error = await handleSpeechVocabulary({
      flags: new Map(),
      json: false,
      client: makeClient(call)
    }).catch((err: unknown) => err)

    expect(error).toBeInstanceOf(RuntimeClientError)
    expect(error).toMatchObject({ code: 'incompatible_runtime' })
  })
})
