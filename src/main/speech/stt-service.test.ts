import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { ModelManager } from './model-manager'
import type { SttEvent, SttEventSink } from './stt-service'
import { SttService } from './stt-service'

const recognizer: { sink: SttEventSink | null } = vi.hoisted(() => ({ sink: null }))

vi.mock('./stt-session-start', () => ({
  startSttDictation: async (_state: unknown, _modelId: string, sink: SttEventSink) => {
    recognizer.sink = sink
  }
}))

describe('SttService with Traditional Chinese output', () => {
  it('delivers ready, final and stopped as they happen once start resolves', async () => {
    const models = new ModelManager(mkdtempSync(join(tmpdir(), 'stt-service-')), () => {
      throw new Error('no downloads in this test')
    })
    const service = new SttService(models, () => {
      throw new Error('no worker in this test')
    })
    const delivered: SttEvent[] = []
    await service.startDictation('whisper-tiny', (event) => delivered.push(event), [], 'desktop', {
      dictationLanguage: 'zh-Hant',
      removeFillerWords: false
    })
    recognizer.sink?.({ type: 'ready' })
    recognizer.sink?.({ type: 'final', text: '这个软件' })
    recognizer.sink?.({ type: 'stopped' })
    expect(delivered).toEqual([
      { type: 'ready' },
      { type: 'final', text: '這個軟體' },
      { type: 'stopped' }
    ])
  })
})
