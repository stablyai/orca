import { expect, it, vi } from 'vitest'
import type { EditorGet, EditorSet } from '../types/editor-set-get'
import { beginLinkOpenRequest } from '@/lib/links/link-open-request'
import { createMarkdownLinkAction } from './markdown-link-action'

const mocks = vi.hoisted(() => ({
  started: Promise.withResolvers<void>(),
  loaded: Promise.withResolvers<void>(),
  openFile: vi.fn(),
  openUrl: vi.fn()
}))

vi.mock('@/store/bots/bot-chat-document-tabs', () => ({
  botChatResultPlacement: () => ({ groupId: 'right', homeFolder: '/repo', isCurrent: () => true })
}))
vi.mock('@/components/editor/markdown-preview/links/markdown-preview-link-open', async () => {
  mocks.started.resolve()
  await mocks.loaded.promise
  return { openBotChatResultFile: mocks.openFile }
})
vi.mock('@/components/editor/markdown/link-routing/markdown-external-url-open', () => ({
  openMarkdownExternalUrl: (...args: unknown[]) => {
    beginLinkOpenRequest()
    mocks.openUrl(...args)
  }
}))

it('allows a newer web link to supersede a result file still loading its opener', async () => {
  const set: EditorSet = () => {}
  const { activateMarkdownLink } = createMarkdownLinkAction(set, vi.fn<EditorGet>())
  const context = {
    sourceFilePath: '/repo/결과물.md',
    worktreeId: 'workspace',
    worktreeRoot: '/repo',
    sourceOwner: { kind: 'local' as const }
  }
  const oldFile = activateMarkdownLink('./report.md', context)
  await mocks.started.promise
  await activateMarkdownLink('https://example.invalid/new', context)
  mocks.loaded.resolve()
  await oldFile
  expect(mocks.openUrl).toHaveBeenCalledOnce()
  expect(mocks.openFile).not.toHaveBeenCalled()

  await activateMarkdownLink('./newer-report.md', context)
  expect(mocks.openFile).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      absolutePath: '/repo/newer-report.md',
      isLatest: expect.any(Function)
    })
  )
})
