import { describe, expect, it } from 'vitest'
import { createDictationDictionary } from '#shared/speech/dictation/dictation-term-spelling'
import { dictationSetupSchema } from './dictation-reply-schema'

describe('dictationSetupSchema', () => {
  it('preserves workspace hint flags so mobile skips near-miss rewrites on inferred symbols', () => {
    const parsed = dictationSetupSchema.parse({
      enabled: true,
      selectedModelId: 'whisper-tiny',
      dictationTerms: [
        { term: 'SupaBase', heardAs: 'supa base', hint: true },
        { term: 'Orca', heardAs: 'orka' }
      ],
      models: []
    })

    expect(parsed.dictationTerms).toEqual([
      { term: 'SupaBase', heardAs: 'supa base', hint: true },
      { term: 'Orca', heardAs: 'orka' }
    ])

    const rewrite = createDictationDictionary(parsed.dictationTerms, ['en'])
    expect(rewrite?.('use supa base here')).toBe('use SupaBase here')
    expect(rewrite?.('Use Superbase here.')).toBe('Use Superbase here.')
    expect(rewrite?.('use orka here')).toBe('use Orca here')
  })
})
