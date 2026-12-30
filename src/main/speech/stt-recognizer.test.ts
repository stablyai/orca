import { describe, expect, it } from 'vitest'
import { isTranscribeCppModelFile } from './stt-recognizer'

describe('isTranscribeCppModelFile', () => {
  it('finds a picked model file whatever the case of its extension', () => {
    expect(['ggml-small.BIN'].find(isTranscribeCppModelFile)).toBe('ggml-small.BIN')
    expect(['model.GGUF'].find(isTranscribeCppModelFile)).toBe('model.GGUF')
    expect(['tokens.txt'].find(isTranscribeCppModelFile)).toBeUndefined()
  })
})
