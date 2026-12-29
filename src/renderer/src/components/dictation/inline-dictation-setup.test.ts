import { afterEach, expect, it, vi } from 'vitest'
import { resolveWindowShortcutAction } from '#shared/keybindings/window-shortcut-policy'
import { resolveWindowShortcutDispatch } from '#shared/keybindings/window-shortcut-dispatch'
import { getDefaultVoiceSettings } from '#shared/orca-profiles/constants'
import { dispatchDictationControl, listenForDictationSetup } from './dictation-control-events'
import { startInlineSetup } from './inline-dictation-setup'
import { setupPhase, type SpeechModelUpdateTarget } from './speech-model-update-target'

vi.mock('@/i18n/i18n', () => ({ translate: (_key: string, text: string) => text }))
vi.mock('sonner', () => ({ toast: { message: vi.fn(), error: vi.fn() } }))

afterEach(() => {
  vi.unstubAllGlobals()
})

function desktop(observing = false) {
  const voice = getDefaultVoiceSettings()
  const closed = Promise.withResolvers<void>()
  const permission = Promise.withResolvers<string>()
  const downloads: string[] = []
  const transfers = new Map<string, ReturnType<typeof Promise.withResolvers<void>>>()
  const phases: string[] = []
  let target: SpeechModelUpdateTarget | undefined
  let keyDown: (() => void) | undefined
  let cancel = () => {}
  const catalog = [
    { id: 'english', provider: 'local' },
    { id: 'multilingual', provider: 'local', recommended: true }
  ]
  vi.stubGlobal('document', new EventTarget())
  vi.stubGlobal('window', {
    api: {
      ui: {
        onDictationKeyDown: (callback: () => void) => {
          keyDown = callback
          return () => {
            keyDown = undefined
          }
        }
      },
      developerPermissions: {
        request: async ({ id }: { id: string }) => ({
          status: id === 'microphone' ? await permission.promise : 'denied'
        })
      },
      speech: {
        getCatalog: async ({ recommend }: { recommend?: boolean }) => (recommend ? catalog : []),
        getModelStates: async () =>
          observing ? [{ id: 'multilingual', status: 'downloading' }] : [],
        downloadModel: (id: string) => {
          downloads.push(id)
          const transfer = Promise.withResolvers<void>()
          transfers.set(id, transfer)
          return transfer.promise
        },
        cancelDownload: async (id: string) => {
          downloads.push(`cancel ${id}`)
          transfers.get(id)?.resolve()
        }
      }
    }
  })
  const dispose = listenForDictationSetup(() => {
    cancel = startInlineSetup(
      () => voice,
      () => undefined,
      async (next) => {
        Object.assign(voice, next)
      },
      async () => {},
      (next) => {
        target = next
        phases.push(`${next.model.id} ${next.inline?.phase}`)
      },
      () => {
        cancel()
        closed.resolve()
      }
    )
  })
  return {
    voice,
    downloads,
    phases,
    transfers,
    permission,
    dispose,
    press: () => keyDown?.(),
    closed: closed.promise,
    cancel: () => cancel(),
    cancelShown: () => {
      target?.inline?.cancel()
      cancel()
    },
    choose: (id: string) => target?.inline?.select(id)
  }
}

it.each(['darwin', 'linux', 'win32'] as const)(
  'routes the first dictation chord on %s',
  async (platform) => {
    const host = desktop()
    const input = {
      key: 'e',
      code: 'KeyE',
      meta: platform === 'darwin',
      control: platform !== 'darwin'
    }
    const action = resolveWindowShortcutAction(input, platform)
    if (action?.type !== 'dictationKeyDown') {
      throw new Error('Expected dictation shortcut')
    }
    const context = {
      input,
      voice: host.voice,
      floatingPanelFocused: false,
      floatingTerminalInputFocused: false,
      isAutoRepeat: false
    }
    expect(resolveWindowShortcutDispatch(action, { ...context, isAutoRepeat: true })).toBe(
      'consume'
    )
    expect(
      resolveWindowShortcutDispatch(action, { ...context, input: { ...input, isComposing: true } })
    ).toBe('pass')
    if (resolveWindowShortcutDispatch(action, context) === 'dispatch') {
      host.press()
    }
    await vi.waitFor(() => expect(host.downloads).toEqual(['multilingual']))
    host.permission.resolve('granted')
    host.transfers.get('multilingual')?.resolve()
    await vi.waitFor(() =>
      expect(host.phases).toEqual(['multilingual downloading', 'multilingual tracking'])
    )
    expect(host.voice).toMatchObject({ sttModel: 'multilingual', enabled: true })
    host.dispose()
  }
)

it('switches a mic-started download while permission is pending and ignores the old completion', async () => {
  const host = desktop()
  dispatchDictationControl('toggle')
  await vi.waitFor(() => expect(host.downloads).toEqual(['multilingual']))
  host.choose('english')
  await vi.waitFor(() =>
    expect(host.downloads).toEqual(['multilingual', 'cancel multilingual', 'english'])
  )
  host.permission.resolve('granted')
  host.transfers.get('english')?.resolve()
  await vi.waitFor(() =>
    expect(host.phases).toEqual([
      'multilingual downloading',
      'english downloading',
      'english tracking'
    ])
  )
  expect(host.voice).toMatchObject({ sttModel: 'english', enabled: true })
  host.dispose()
})

it('drops a late microphone grant after cancellation and detaches both triggers', async () => {
  const host = desktop()
  dispatchDictationControl('start')
  await vi.waitFor(() => expect(host.downloads).toEqual(['multilingual']))
  host.cancel()
  host.dispose()
  host.permission.resolve('granted')
  dispatchDictationControl('toggle')
  host.press()
  await new Promise<void>((resolve) => setImmediate(resolve))
  expect(host.voice).toMatchObject({ enabled: false, sttModel: '' })
  expect(host.downloads).toEqual(['multilingual', 'cancel multilingual'])
  expect(host.phases).toEqual(['multilingual downloading'])
})

it('retries the chosen model after a rejected transfer', async () => {
  const host = desktop()
  host.permission.resolve('unsupported')
  dispatchDictationControl('toggle')
  await vi.waitFor(() => expect(host.voice.enabled).toBe(true))
  host.transfers.get('multilingual')?.reject(new Error('offline'))
  await vi.waitFor(() => expect(host.phases.at(-1)).toBe('multilingual failed'))
  host.choose('multilingual')
  await vi.waitFor(() => expect(host.downloads).toEqual(['multilingual', 'multilingual']))
  host.transfers.get('multilingual')?.resolve()
  await vi.waitFor(() => expect(host.phases.at(-1)).toBe('multilingual tracking'))
  host.dispose()
})

it('cancels only the inline transfer once on microphone denial', async () => {
  const host = desktop()
  dispatchDictationControl('toggle')
  await vi.waitFor(() => expect(host.downloads).toEqual(['multilingual']))
  host.permission.resolve('denied')
  await host.closed
  host.cancel()
  expect(host.downloads).toEqual(['multilingual', 'cancel multilingual'])
  expect(host.voice).toMatchObject({ enabled: false, sttModel: '' })
  host.dispose()
})

it('waits for permission and the shared model state before announcing readiness', () => {
  expect(setupPhase('downloading', 'done')).toBe('downloading')
  expect(setupPhase('tracking', 'downloading')).toBe('downloading')
  expect(setupPhase('tracking', 'notice')).toBe('failed')
  expect(setupPhase('tracking', 'done')).toBe('done')
})

it('preserves a manual selection made while microphone permission is pending', async () => {
  const host = desktop()
  dispatchDictationControl('toggle')
  await vi.waitFor(() => expect(host.downloads).toEqual(['multilingual']))
  host.voice.sttModel = 'english'
  host.permission.resolve('granted')
  await vi.waitFor(() => expect(host.downloads).toEqual(['multilingual', 'cancel multilingual']))
  expect(host.voice).toMatchObject({ enabled: false, sttModel: 'english' })
  host.dispose()
})

it('leaves a Settings download running after microphone denial and disposal', async () => {
  const host = desktop(true)
  dispatchDictationControl('toggle')
  host.permission.resolve('denied')
  await host.closed
  host.cancel()
  expect(host.phases).toEqual(['multilingual downloading'])
  expect(host.downloads).toEqual([])
  expect(host.voice.enabled).toBe(false)
  host.dispose()
})

it('honors an explicit cancellation of the observed Settings download', async () => {
  const host = desktop(true)
  dispatchDictationControl('toggle')
  host.permission.resolve('granted')
  await vi.waitFor(() => expect(host.phases.at(-1)).toBe('multilingual tracking'))
  host.cancelShown()
  expect(host.downloads).toEqual(['cancel multilingual'])
  host.dispose()
})
