import { createElement, type ReactNode } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ListRow } from '../../components/list/ListGroup'
import { activateMobileUiLocale, translate } from '../../i18n/mobile-i18n'
import { dictationModelLabel, type MobileSpeechSetup } from '../mobile-dictation-setup'
import { VoiceModelList } from './VoiceModelList'

vi.mock('expo-localization', () => ({ getLocales: () => [], useLocales: () => [] }))
vi.mock('react-native', () => ({
  ActivityIndicator: (props: Record<string, unknown>) => createElement('ActivityIndicator', props),
  View: ({ children, ...props }: { children?: ReactNode }) =>
    createElement('View', props, children),
  StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 },
  Platform: { OS: 'ios', select: (o: Record<string, unknown>) => o.ios },
  useColorScheme: () => 'dark',
  Appearance: { getColorScheme: () => 'dark', addChangeListener: () => ({ remove: () => {} }) }
}))
vi.mock('lucide-react-native', () => ({
  Download: (props: Record<string, unknown>) => createElement('Download', props),
  Trash2: (props: Record<string, unknown>) => createElement('Trash2', props)
}))
vi.mock('../../components/list/ListGroup', () => ({
  ListGroup: ({ children }: { children?: ReactNode }) => createElement('ListGroup', null, children),
  ListRow: (props: Record<string, unknown>) => createElement('ListRow', props)
}))
vi.mock('../../components/list/SwipeRowActions', () => ({
  SwipeRowActions: ({
    children
  }: {
    children: (guardPress: (onPress: () => void) => () => void) => ReactNode
  }) =>
    createElement(
      'SwipeRowActions',
      null,
      children((onPress) => onPress)
    )
}))

const setup: MobileSpeechSetup = {
  enabled: true,
  selectedModelId: 'openai-compatible',
  dictationMode: 'toggle',
  models: [
    {
      id: 'openai-compatible',
      label: 'OpenAI-compatible',
      provider: 'openai',
      status: 'ready',
      sizeBytes: null,
      progress: null
    },
    {
      id: 'openai-gpt-transcribe',
      label: 'GPT Transcribe',
      provider: 'openai',
      status: 'ready',
      sizeBytes: null,
      progress: null
    }
  ]
}

describe('mobile speech model label localization', () => {
  let renderer: ReactTestRenderer | null = null

  beforeEach(async () => {
    await activateMobileUiLocale('en')
  })

  afterEach(async () => {
    if (renderer) {
      const mounted = renderer
      renderer = null
      await act(async () => {
        mounted.unmount()
      })
    }
    await activateMobileUiLocale('en')
  })

  it('localizes openai-compatible in VoiceModelList when switched to zh-Hant while keeping other labels', async () => {
    await act(async () => {
      renderer = create(
        createElement(VoiceModelList, {
          setup,
          disabled: false,
          busyAction: null,
          onUseModel: vi.fn(),
          onDownload: vi.fn(),
          onDelete: vi.fn()
        })
      )
    })

    const rowTitles = (): unknown[] =>
      renderer?.root.findAllByType(ListRow).map((node) => node.props.title) ?? []

    expect(rowTitles()).toEqual(['OpenAI-compatible', 'GPT Transcribe'])

    await act(async () => {
      await activateMobileUiLocale('zh-Hant')
    })

    expect(rowTitles()).toEqual(['OpenAI 相容', 'GPT Transcribe'])
    expect(dictationModelLabel({ id: 'openai-compatible', label: undefined }, translate)).toBe(
      'OpenAI 相容'
    )
    expect(dictationModelLabel({ id: 'whisper-tiny', label: undefined }, translate)).toBe(
      'whisper-tiny'
    )
  })
})
