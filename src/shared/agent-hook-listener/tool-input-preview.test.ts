import { describe, expect, it } from 'vitest'
import { deriveToolInputPreview } from './tool-input-preview'

describe('deriveToolInputPreview', () => {
  it('ignores tool names inherited from Object.prototype', () => {
    for (const toolName of ['toString', 'constructor', 'hasOwnProperty', '__proto__']) {
      expect(deriveToolInputPreview(toolName, { command: 'ls' })).toBeUndefined()
    }
    expect(deriveToolInputPreview('Bash', { command: 'ls' })).toBe('ls')
  })
})
