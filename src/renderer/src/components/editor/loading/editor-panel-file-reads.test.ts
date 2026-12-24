import { expect, it } from 'vitest'
import { completeEditorPanelFileRead, readEditorPanelFileContent } from './editor-panel-file-reads'
import type { FileContent } from './editor-panel-content-types'
import type { RuntimeFileReadArgs } from '@/runtime/files/runtime-file-client-types'

it('keeps shared read results separate from per-tab reload generations and access routes', async () => {
  const readArgs: RuntimeFileReadArgs = {
    target: { kind: 'local' },
    filePath: '/synthetic/report.pdf',
    terminalArtifactGrantId: 'old-grant'
  }
  const source: FileContent = {
    content: 'synthetic',
    isBinary: true,
    mimeType: 'application/pdf',
    terminalArtifactGrantId: 'renewed-grant'
  }
  const first = readEditorPanelFileContent('synthetic-shared-read', undefined, async () => source)
  const second = readEditorPanelFileContent('synthetic-shared-read', undefined, async () => {
    throw new Error('unexpected second read')
  })
  const [firstResult, secondResult] = await Promise.all([first, second])
  expect(firstResult).toBe(secondResult)
  const tabOne = completeEditorPanelFileRead(firstResult, readArgs, 1)
  const tabTwo = completeEditorPanelFileRead(secondResult, readArgs, 2)
  expect(tabOne.fileContentReloadNonce).toBe(1)
  expect(tabTwo.fileContentReloadNonce).toBe(2)
  expect(source.fileContentReloadNonce).toBeUndefined()
  expect(tabOne.byteSource).toEqual({ ...readArgs, terminalArtifactGrantId: 'renewed-grant' })
  expect(readArgs.terminalArtifactGrantId).toBe('old-grant')
  const text = completeEditorPanelFileRead({ content: 'text', isBinary: false }, readArgs, 2)
  expect(text.byteSource).toBeUndefined()
  expect(text.content).toBe('text')
  expect(text.fileContentReloadNonce).toBeUndefined()
})
