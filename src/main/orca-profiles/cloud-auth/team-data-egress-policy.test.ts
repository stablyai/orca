import { afterEach, expect, it, vi } from 'vitest'
import {
  ORCA_CLOUD_TEAM_POLICY_FLAGS,
  type OrcaCloudTeamFeatureFlag
} from '../../../shared/orca-profiles/orca-cloud-team-policy'
import { CLOUD_VOICE_BLOCKED_BY_TEAM_ERROR } from '../../../shared/speech/dictation/host-dictation-error-messages'
import { SkillCloudService } from '../../skills/cloud/skill-cloud-package-service'
import { resolveCloudTranscriptionTarget } from '../../speech/cloud-transcription-target'
import {
  saveVerifiedOpenAiCompatibleSpeechProvider,
  saveVerifiedOpenAiSpeechApiKey
} from '../../speech/openai-api-key-verification'
import { saveVerifiedGrokSpeechProvider } from '../../speech/grok-speech-provider-verification'
import { OpenAiTranscriptionSession } from '../../speech/openai-transcription-client'

const { blocked, fetch, readKey, runOperation } = vi.hoisted(() => ({
  blocked: new Set<string>(),
  fetch: vi.fn(),
  readKey: vi.fn(async () => 'sk-test'),
  runOperation: vi.fn()
}))

vi.mock('./active-team-capabilities', () => ({
  isTeamFeatureBlocked: (flag: OrcaCloudTeamFeatureFlag) => blocked.has(flag)
}))
vi.mock('../../network/http-client', () => ({ getMainHttpClient: () => ({ fetch }) }))
vi.mock('../../speech/openai-api-key-store', () => ({
  canReadOpenAiSpeechApiKey: vi.fn(),
  hasOpenAiSpeechApiKey: vi.fn(),
  readOpenAiSpeechApiKey: readKey,
  saveOpenAiSpeechApiKey: vi.fn()
}))
vi.mock('../../skills/cloud/skill-cloud-auth', () => ({
  runSkillCloudOperation: ({
    operation
  }: {
    operation: (token: string, apiUrl: string) => Promise<unknown>
  }) => runOperation(operation)
}))

afterEach(() => {
  blocked.clear()
  vi.clearAllMocks()
})

it('uploads no recorded audio once the team turns cloud voice off mid-dictation', async () => {
  const session = new OpenAiTranscriptionSession(() =>
    resolveCloudTranscriptionTarget('openai-gpt-transcribe')
  )
  session.feedAudio(new Float32Array(16_000).fill(0.1), 16_000)
  blocked.add(ORCA_CLOUD_TEAM_POLICY_FLAGS.cloudVoice)

  await expect(session.finish()).rejects.toThrow(CLOUD_VOICE_BLOCKED_BY_TEAM_ERROR)
  expect(readKey).not.toHaveBeenCalled()
  expect(fetch).not.toHaveBeenCalled()
})

it('sends no audio when the rule arrives while the key loads or before the retry', async () => {
  const dictate = () => {
    const session = new OpenAiTranscriptionSession(
      () => resolveCloudTranscriptionTarget('openai-gpt-transcribe'),
      undefined,
      ['Orca']
    )
    session.feedAudio(new Float32Array(16_000).fill(0.1), 16_000)
    return session.finish()
  }
  const sent = vi.fn()
  fetch.mockImplementation(async (_url, init) => {
    init.beforeSend?.()
    sent()
    blocked.add(ORCA_CLOUD_TEAM_POLICY_FLAGS.cloudVoice)
    return Response.json({}, { status: 400 })
  })
  await expect(dictate()).rejects.toThrow(CLOUD_VOICE_BLOCKED_BY_TEAM_ERROR)
  expect(sent).toHaveBeenCalledOnce()

  blocked.clear()
  sent.mockClear()
  readKey.mockImplementationOnce(async () => {
    blocked.add(ORCA_CLOUD_TEAM_POLICY_FLAGS.cloudVoice)
    return 'sk-test'
  })
  await expect(dictate()).rejects.toThrow(CLOUD_VOICE_BLOCKED_BY_TEAM_ERROR)
  expect(sent).not.toHaveBeenCalled()
})

it('creates no skill link when the rule arrives during the last check', async () => {
  runOperation.mockImplementation((operation) => operation('token', 'https://cloud.example.com'))
  const globalFetch = vi.spyOn(globalThis, 'fetch')
  await expect(
    new SkillCloudService('/unused').createShare('package', {}, async () => {
      blocked.add(ORCA_CLOUD_TEAM_POLICY_FLAGS.skillSharing)
    })
  ).rejects.toThrow('Skill sharing is turned off by your team.')
  expect(globalFetch).not.toHaveBeenCalled()
  expect(fetch).not.toHaveBeenCalled()
})

it('contacts no speech provider to check credentials while cloud voice is off', async () => {
  blocked.add(ORCA_CLOUD_TEAM_POLICY_FLAGS.cloudVoice)

  await expect(saveVerifiedOpenAiSpeechApiKey('sk-test')).rejects.toThrow(
    CLOUD_VOICE_BLOCKED_BY_TEAM_ERROR
  )
  await expect(
    saveVerifiedOpenAiCompatibleSpeechProvider({
      baseUrl: 'https://speech.example.com/v1',
      model: 'whisper',
      apiKey: 'k'
    })
  ).rejects.toThrow(CLOUD_VOICE_BLOCKED_BY_TEAM_ERROR)
  await expect(
    saveVerifiedGrokSpeechProvider({ baseUrl: '', model: '', apiKey: 'k' })
  ).rejects.toThrow(CLOUD_VOICE_BLOCKED_BY_TEAM_ERROR)
  expect(fetch).not.toHaveBeenCalled()
})

it('refuses skill uploads and links before any request when the team blocks sharing', async () => {
  runOperation.mockImplementation((operation) => operation('token', 'https://cloud.example.com'))
  const globalFetch = vi.spyOn(globalThis, 'fetch')
  blocked.add(ORCA_CLOUD_TEAM_POLICY_FLAGS.skillSharing)
  const cloud = new SkillCloudService('/unused')

  await expect(
    cloud.publishVersion({
      packageId: 'package',
      archivePath: '/unused',
      archiveSha256: 'a'.repeat(64),
      compressedBytes: 1,
      releaseNotes: ''
    })
  ).rejects.toThrow('Skill sharing is turned off by your team.')
  await expect(cloud.createShare('package', {})).rejects.toThrow(
    'Skill sharing is turned off by your team.'
  )
  expect(globalFetch).not.toHaveBeenCalled()
  expect(fetch).not.toHaveBeenCalled()
})
