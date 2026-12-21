import { expect, it } from 'vitest'
import {
  MARKDOWN_PREVIEW_PRELOAD,
  stageMarkdownPreviewContent,
  takeMarkdownPreviewContent
} from './markdown-preview-preload'

it('keeps a dropped snapshot with its preview and never supplies it to an ordinary reopen', async () => {
  const preload = stageMarkdownPreviewContent('old disk text')
  const retired = {
    mode: 'markdown-preview',
    markdownPreviewDiskOnly: true,
    [MARKDOWN_PREVIEW_PRELOAD]: preload
  }
  const reopened = { mode: 'markdown-preview', markdownPreviewDiskOnly: false }
  preload.settle(true)
  expect(takeMarkdownPreviewContent(reopened)).toBeUndefined()
  await expect(takeMarkdownPreviewContent(retired)).resolves.toBe('old disk text')
  expect(takeMarkdownPreviewContent(retired)).toBeUndefined()
})

it('does not serve a snapshot to a non-disk preview or after placement is refused', async () => {
  const preload = stageMarkdownPreviewContent('unplaced')
  const preview = {
    mode: 'markdown-preview',
    markdownPreviewDiskOnly: false,
    [MARKDOWN_PREVIEW_PRELOAD]: preload
  }
  expect(takeMarkdownPreviewContent(preview)).toBeUndefined()
  const content = takeMarkdownPreviewContent({ ...preview, markdownPreviewDiskOnly: true })
  preload.settle(false)
  await expect(content).resolves.toBeNull()
})
