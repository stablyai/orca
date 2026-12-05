import { defineFixture } from '../../../../component-fixtures/component-fixture'
import IpynbViewer from './IpynbViewer'
import { MAX_NOTEBOOK_SOURCE_VIEW_CHARS } from '../../../../../../shared/editor/notebooks/notebook-file-size-limit'

const NOTEBOOK_PATH = '/fixture/project/notebooks/images.ipynb'
const ATTACHED_PNG =
  'iVBORw0KGgoAAAANSUhEUgAAADAAAAAwCAIAAADYYG7QAAAAa0lEQVR42u3YoRGAMBBFwauComiTQsHiwpDPEbGZU1Erck+ktmNfagoICAgI6DXovJ2Z+wwopRniqlkTAGU1s6C4JgZqe92PQJ27NgY1b74O6ZAO6ZAO6ZAO6ZAO6ZAOfdohvx9AQEBAv88FbSgekUbcSnAAAAAASUVORK5CYII='
const svg = (fill: string, label: string): string =>
  btoa(
    `<svg xmlns="http://www.w3.org/2000/svg" width="48" height="48"><rect width="48" height="48" rx="10" fill="${fill}"/><text x="24" y="31" font-family="sans-serif" font-size="20" font-weight="700" fill="#fff" text-anchor="middle">${label}</text></svg>`
  )
const FILES: Record<string, string> = {
  '/fixture/project/assets/stop.png': svg('#dc2626', '!'),
  '/fixture/project/assets/info.png': svg('#2563eb', 'i')
}
const notebook = JSON.stringify({
  nbformat: 4,
  nbformat_minor: 5,
  metadata: { language_info: { name: 'python' } },
  cells: [
    {
      id: 'relative',
      cell_type: 'markdown',
      metadata: {},
      source: ['Markdown image, relative path:\n', '\n', '![info](../assets/info.png)']
    },
    {
      id: 'html',
      cell_type: 'markdown',
      metadata: {},
      source: [
        'Raw HTML image, relative path:\n',
        '\n',
        '<img src="../assets/stop.png" width="48">'
      ]
    },
    {
      id: 'attachment',
      cell_type: 'markdown',
      metadata: {},
      source: ['Cell attachment:\n', '\n', '![pasted](attachment:pic.png)'],
      attachments: { 'pic.png': { 'image/png': ATTACHED_PNG } }
    }
  ]
})

export const markdownImages = defineFixture({
  width: 640,
  setup: () => {
    Object.assign(window.api.fs, {
      readFile: ({ filePath }: { filePath: string }) =>
        FILES[filePath]
          ? Promise.resolve({ content: FILES[filePath], isBinary: true, mimeType: 'image/svg+xml' })
          : Promise.reject(new Error('not found'))
    })
  },
  render: () => (
    <div className="h-[460px] bg-background">
      <IpynbViewer
        content={notebook}
        fileId={NOTEBOOK_PATH}
        filePath={NOTEBOOK_PATH}
        worktreeId="fixture-worktree"
        scrollCacheKey="fixture"
        onContentChange={() => {}}
        onDirtyStateHint={() => {}}
        onSave={() => Promise.resolve(true)}
      />
    </div>
  )
})

/** A notebook over 50 MB that isn't valid JSON: Orca names it and sends it to an external editor. */
export const invalidOversizedNotebook = defineFixture({
  width: 640,
  render: () => {
    // Built on render so only this fixture holds the 50 MiB text.
    const text = `{"cells": [${' '.repeat(MAX_NOTEBOOK_SOURCE_VIEW_CHARS)}`
    return (
      <div className="h-[260px] bg-background">
        <IpynbViewer
          content={text}
          loadedContent={text}
          fileId="/fixture/project/train.ipynb"
          filePath="/fixture/project/train.ipynb"
          worktreeId=""
          scrollCacheKey="invalid-oversized"
          onContentChange={() => {}}
          onDirtyStateHint={() => {}}
          onSave={() => Promise.resolve(false)}
        />
      </div>
    )
  }
})
