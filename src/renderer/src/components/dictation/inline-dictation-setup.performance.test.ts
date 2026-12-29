// Guards the inline setup regression on the #91084 stack: opening progress repeated the host check.
import { expect, it, vi } from 'vitest'
import { getDefaultVoiceSettings } from '#shared/orca-profiles/constants'
import { countIo, expectIoAtScale } from '#shared/testing/operation-count.test-support'
import { checkSpeechModelUpdate } from './speech-model-update-check'
import { startInlineSetup } from './inline-dictation-setup'

vi.mock('@/store/index', () => ({
  useAppStore: { getState: () => ({ setModelStates: () => {} }) }
}))
vi.mock('@/i18n/i18n', () => ({ translate: (_key: string, text: string) => text }))
vi.mock('sonner', () => ({ toast: { error: vi.fn() } }))

it('observes a checked transfer without repeating catalog or model-state reads', async () => {
  const voice = { ...getDefaultVoiceSettings(), enabled: true, sttModel: 'configured' }
  const speech = {
    getCatalog: async () => [{ id: 'configured', provider: 'local' }],
    getModelStates: async () => [{ id: 'configured', status: 'downloading' }]
  }
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.stubGlobal('window', {
    api: { speech, developerPermissions: { request: async () => ({ status: 'granted' }) } }
  })
  const io = countIo()
  try {
    io.spy('rpc', speech, 'getCatalog', 'getModelStates')
    await expectIoAtScale(
      async () => {
        const target = await checkSpeechModelUpdate(voice)
        if (!target) {
          throw new Error('Expected a configured transfer')
        }
        return target
      },
      async (target, size) => {
        const sessions = Array.from({ length: size }, () => {
          const phases: string[] = []
          const dispose = startInlineSetup(
            () => voice,
            () => undefined,
            async () => {},
            async () => {
              await speech.getModelStates()
            },
            ({ inline }) => phases.push(inline?.phase ?? 'notice'),
            () => phases.push('closed'),
            target
          )
          return { phases, dispose }
        })
        await io.settled()
        for (const { phases, dispose } of sessions) {
          expect(phases).toEqual(['downloading', 'tracking'])
          dispose()
        }
      },
      { io, n: 1, ceiling: { fs: 0, rpc: 0, sql: 0 } }
    )
  } finally {
    io.restore()
    vi.unstubAllGlobals()
    vi.useRealTimers()
  }
})
