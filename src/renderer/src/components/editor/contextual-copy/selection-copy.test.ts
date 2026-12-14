import { describe, expect, it } from 'vitest'
import { formatCopiedSelectionWithContext } from './selection-copy'

describe('formatCopiedSelectionWithContext', () => {
  it('fences a selection that contains a code block with a longer fence', () => {
    const selectedText = 'Install:\n\n```bash\nnpm i\n```\n\nThen run it.\n'

    expect(
      formatCopiedSelectionWithContext({
        relativePath: 'README.md',
        language: 'markdown',
        selection: { startLineNumber: 3, startColumn: 1, endLineNumber: 10, endColumn: 1 },
        selectedText
      })
    ).toBe(`File: README.md\nLines: 3-9\n\n\`\`\`\`markdown\n${selectedText}\`\`\`\``)
  })
})
