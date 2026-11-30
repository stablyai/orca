// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, renderHook } from '@testing-library/react'
import type { Components } from 'react-markdown'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MarkdownDocument } from '../../../../../../shared/file-listing/file-document'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { ORCA_WORKTREE_FILE_CHANGE_EVENT } from '@/runtime/files/watching/worktree-file-change-event'
import {
  MARKDOWN_DOC_LINK_PREFIX,
  getMarkdownDocumentIndex
} from '../../markdown/documents/markdown-doc-links'
import { useMarkdownDocuments } from '../../markdown/documents/useMarkdownDocuments'
import { MarkdownPreviewAnnotationContext } from '../review/markdown-preview-annotation-context'
import { MarkdownPreviewBody } from './MarkdownPreviewBody'
import { MarkdownPreviewDocumentIndexContext } from './MarkdownPreviewDocLink'
import { MarkdownPreviewImageContext } from './MarkdownPreviewImage'
import { useMarkdownPreviewComponents } from './use-markdown-preview-components'

const ROOT = '/repo'
const listedDocs: MarkdownDocument[] = [
  { filePath: '/repo/README.md', relativePath: 'README.md', basename: 'README.md', name: 'README' },
  {
    filePath: '/repo/docs/guide.md',
    relativePath: 'docs/guide.md',
    basename: 'guide.md',
    name: 'guide'
  }
]

const storeState = vi.hoisted(() => ({
  openModal: vi.fn()
}))

vi.mock('@/store/index', () => {
  const useAppStore = Object.assign(
    (selector: (state: typeof storeState) => unknown) => selector(storeState),
    { getState: () => storeState }
  )
  return { useAppStore }
})
vi.mock('@/store', () => {
  const useAppStore = Object.assign(
    (selector: (state: typeof storeState) => unknown) => selector(storeState),
    { getState: () => storeState }
  )
  return { useAppStore }
})
vi.mock('../../markdown/documents/markdown-document-worktree-path-selector', () => ({
  selectMarkdownDocumentWorktreePath: () => ROOT
}))
vi.mock('@/lib/workspace/ownership/connection-owner-resolution', () => ({
  getConnectionIdFromState: () => null
}))
vi.mock('@/lib/files/access/file-owner-runtime-target', () => ({
  getRuntimeTargetForFileOwner: () => ({ kind: 'local' })
}))
vi.mock('../../file-ownership/restored-editor-workspace-runtime-owner', () => ({
  findRestoredEditorWorkspaceRuntimeOwner: () => null
}))
vi.mock('@/runtime/files/metadata/runtime-file-metadata-client', () => ({
  listRuntimeMarkdownDocuments: async () => listedDocs.map((doc) => ({ ...doc })),
  statRuntimePath: async () => ({ size: 0, isDirectory: false, mtime: 0 })
}))

function createOpenMarkdown(filePath: string): OpenFile {
  return {
    id: filePath,
    filePath,
    relativePath: filePath.slice(ROOT.length + 1),
    worktreeId: 'wt-1',
    language: 'markdown',
    isDirty: false,
    mode: 'edit'
  }
}

type ComponentsFoundation = Parameters<typeof useMarkdownPreviewComponents>[0]['foundation']

function createFoundation(): ComponentsFoundation {
  return {
    activateMarkdownLink: vi.fn(),
    isDark: false,
    isMac: false,
    imageRuntimeContext: undefined,
    sourceRoutingWorktreeId: 'wt-1',
    worktreeRoot: ROOT,
    resolvedSourceRuntimeEnvironmentId: 'env-win',
    sourceOwner: { kind: 'runtime', runtimeEnvironmentId: 'env-win' },
    worktreesByRepo: {},
    sourceWorktree: null,
    openFile: vi.fn(),
    openMarkdownPreview: vi.fn(),
    setMarkdownViewMode: vi.fn()
  }
}

const noopAnnotations = {
  activeAnnotationBlockKey: null,
  getMarkdownCommentsForRange: () => [],
  handleAnnotatedMarkdownBlockClick: () => {},
  renderAnnotationControls: () => null,
  wrapAnnotatedBlock: (_tag: string, _node: unknown, rendered: React.ReactNode) => rendered
}

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('Markdown preview reload stability', () => {
  it('keeps the same markdownDocuments reference when an overflow refresh returns unchanged documents', async () => {
    const file = createOpenMarkdown('/repo/README.md')
    const { result } = renderHook(() =>
      useMarkdownDocuments(file, true, 'preview', async () => true)
    )
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000)
    })
    const initial = result.current.markdownDocuments
    expect(initial).toHaveLength(2)

    act(() => {
      window.dispatchEvent(
        new CustomEvent(ORCA_WORKTREE_FILE_CHANGE_EVENT, {
          detail: {
            runtimeEnvironmentId: null,
            payload: { worktreePath: ROOT, events: [{ kind: 'overflow', absolutePath: ROOT }] }
          }
        })
      )
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000)
    })

    expect(result.current.markdownDocuments).toBe(initial)
  })

  it('keeps component identities stable while updating doc links when the document index or opener changes', () => {
    const scrollToAnchor = vi.fn(() => true)
    const foundation = createFoundation()
    const firstOpenDocument = vi.fn()
    const secondOpenDocument = vi.fn()
    const observedComponents: Components[] = []

    function Harness({
      documents,
      onOpenDocument
    }: {
      documents: MarkdownDocument[]
      onOpenDocument: typeof firstOpenDocument
    }) {
      const index = getMarkdownDocumentIndex(documents)
      const { components, previewImageContext } = useMarkdownPreviewComponents({
        foundation,
        viewport: { scrollToAnchor },
        filePath: '/repo/README.md',
        onOpenDocument
      })
      observedComponents.push(components)
      return (
        <MarkdownPreviewDocumentIndexContext value={index}>
          <MarkdownPreviewAnnotationContext value={noopAnnotations}>
            <MarkdownPreviewImageContext value={previewImageContext}>
              <MarkdownPreviewBody
                content={`[Guide](${MARKDOWN_DOC_LINK_PREFIX}guide)`}
                components={components}
              />
            </MarkdownPreviewImageContext>
          </MarkdownPreviewAnnotationContext>
        </MarkdownPreviewDocumentIndexContext>
      )
    }

    const view = render(<Harness documents={[]} onOpenDocument={firstOpenDocument} />)
    const brokenLink = view.getByText('Guide')
    expect(brokenLink.className).toContain('markdown-doc-link-broken')

    view.rerender(<Harness documents={listedDocs} onOpenDocument={secondOpenDocument} />)
    const resolvedLink = view.getByText('Guide')
    expect(resolvedLink.className).toBe('markdown-doc-link')
    expect(observedComponents[1]).toBe(observedComponents[0])
    expect(observedComponents[1].img).toBe(observedComponents[0].img)
    expect(observedComponents[1].code).toBe(observedComponents[0].code)

    fireEvent.click(resolvedLink)
    expect(firstOpenDocument).not.toHaveBeenCalled()
    expect(secondOpenDocument).toHaveBeenCalledWith(listedDocs[1], { anchor: null })
  })
})
