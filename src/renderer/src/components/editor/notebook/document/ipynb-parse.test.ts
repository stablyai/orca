import { describe, expect, it } from 'vitest'
import { parseIpynb } from './ipynb-parse'

function notebookWith(metadata: Record<string, unknown>): string {
  return JSON.stringify({ metadata, cells: [{ cell_type: 'code', source: 'int main() {}' }] })
}

describe('parseIpynb saved stream output', () => {
  it('shows only the final state of carriage-return progress in both on-disk forms', () => {
    const progress = (text: string | string[]) => ({ output_type: 'stream', name: 'stdout', text })
    const notebook = parseIpynb(
      JSON.stringify({
        cells: [
          {
            cell_type: 'code',
            source: '',
            outputs: [
              progress(' 10%\r 50%\r100%\ndone\n'),
              progress([' 10%\r', ' 50%\r', '100%\n', 'done\n']),
              progress(' 50%\r100%\r\r')
            ]
          }
        ]
      })
    )
    expect(notebook.cells[0].outputs).toEqual([
      { kind: 'stream', name: 'stdout', text: '100%\ndone\n' },
      { kind: 'stream', name: 'stdout', text: '100%\ndone\n' },
      { kind: 'stream', name: 'stdout', text: '100%\r\r' }
    ])
  })
})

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

  it('maps the bash kernel and a VS Code shellscript cell to Monaco shell', () => {
    const bash = parseIpynb(notebookWith({ language_info: { name: 'bash' } }))
    expect(bash.language).toBe('shell')
    expect(bash.cells[0].language).toBe('shell')
    const python = parseIpynb(
      JSON.stringify({
        metadata: { language_info: { name: 'python' } },
        cells: [
          { cell_type: 'code', source: 'ls', metadata: { vscode: { languageId: 'shellscript' } } },
          { cell_type: 'code', source: 'x = 1', metadata: { vscode: { languageId: 'python' } } }
        ]
      })
    )
    expect(python.cells.map((cell) => cell.language)).toEqual(['shell', 'python'])
  })

  it.each(['python', 'c', 'c++17x', 'gnu++17'])(
    'leaves the %s kernel language unchanged',
    (language) => {
      expect(parseIpynb(notebookWith({ language_info: { name: language } })).language).toBe(
        language
      )
    }
  )
})

it('joins source and stream fragments exactly while keeping traceback lines separate', () => {
  const document = JSON.stringify({
    cells: [
      {
        cell_type: 'code',
        source: ['n = ', '2\r', '\nprint(n)'],
        outputs: [
          { output_type: 'stream', text: ['he', 'llo'] },
          { output_type: 'error', traceback: ['first', 'last'] }
        ]
      }
    ]
  })
  const [cell] = parseIpynb(document).cells
  expect(cell.source).toBe('n = 2\nprint(n)')
  expect(cell.outputs).toMatchObject([{ text: 'hello' }, { traceback: 'first\nlast' }])
})
