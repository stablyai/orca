// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { expect, it } from 'vitest'
import { getDefaultVoiceSettings } from '#shared/orca-profiles/constants'
import type { VoiceSettings } from '#shared/speech/speech-types'
import { useVoiceSettingsWriter } from './use-voice-settings-writer'

const saved: VoiceSettings = { ...getDefaultVoiceSettings(), readAloudVoiceName: 'A' }

function setup() {
  const writes: { voice: VoiceSettings; finish: () => void }[] = []
  const updateSettings = ({ voice }: { voice?: VoiceSettings }): Promise<void> =>
    new Promise((finish) => writes.push({ voice: voice!, finish }))
  const view = renderHook(
    (settings: VoiceSettings) => useVoiceSettingsWriter(settings, updateSettings),
    {
      initialProps: saved
    }
  )
  return { writes, view }
}

it('keeps every quick edit while earlier writes are still saving', async () => {
  const { writes, view } = setup()
  view.result.current({ readAloudVoiceName: 'B' })
  view.result.current({ readAloudRate: 2 })
  expect(writes[1]!.voice).toMatchObject({ readAloudVoiceName: 'B', readAloudRate: 2 })
  await act(async () => writes[0]!.finish())
  view.rerender(writes[0]!.voice)
  view.result.current({ readAloudVoiceName: 'C' })
  expect(writes[2]!.voice).toMatchObject({ readAloudVoiceName: 'C', readAloudRate: 2 })
})

it('forgets saved edits, so a later change made elsewhere is kept', async () => {
  const { writes, view } = setup()
  view.result.current({ readAloudVoiceName: 'B' })
  await act(async () => writes[0]!.finish())
  view.rerender({ ...writes[0]!.voice, readAloudVoiceName: 'Elsewhere' })
  view.result.current({ readAloudRate: 2 })
  expect(writes[1]!.voice).toMatchObject({ readAloudVoiceName: 'Elsewhere', readAloudRate: 2 })
})
