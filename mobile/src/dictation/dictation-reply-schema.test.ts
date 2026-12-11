import { describe, expect, it } from 'vitest'
import { dictationSetupSchema } from './dictation-reply-schema'

describe('mobile speech setup reply compatibility', () => {
  it('accepts legacy cloud rows and optional host service labels', () => {
    const setup = dictationSetupSchema.parse({
      models: [
        { id: 'openai-gpt-transcribe', provider: 'openai' },
        { id: 'doubao-sauc-realtime', provider: 'openai', cloudService: 'Doubao' }
      ]
    })

    expect(setup.models.map(({ provider, cloudService }) => [provider, cloudService])).toEqual([
      ['openai', undefined],
      ['openai', 'Doubao']
    ])
  })
})
