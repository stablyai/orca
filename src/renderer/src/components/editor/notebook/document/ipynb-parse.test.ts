import { describe, expect, it } from 'vitest'
import { parseIpynb } from './ipynb-parse'

function notebookWith(metadata: Record<string, unknown>): string {
  return JSON.stringify({ metadata, cells: [{ cell_type: 'code', source: 'int main() {}' }] })
}

describe('parseIpynb kernel language', () => {
  it.each(['C++', 'c++', 'C++11', 'C++14', 'C++17', 'C++20', 'C++23'])(
    'maps the %s kernel to Monaco cpp',
    (language) => {
      const fromLanguageInfo = parseIpynb(notebookWith({ language_info: { name: language } }))
      const fromKernelSpec = parseIpynb(notebookWith({ kernelspec: { language } }))
      expect(fromLanguageInfo.language).toBe('cpp')
      expect(fromLanguageInfo.cells[0].language).toBe('cpp')
      expect(fromKernelSpec.language).toBe('cpp')
    }
  )

  it.each(['python', 'c', 'c++17x', 'gnu++17'])(
    'leaves the %s kernel language unchanged',
    (language) => {
      expect(parseIpynb(notebookWith({ language_info: { name: language } })).language).toBe(
        language
      )
    }
  )
})
