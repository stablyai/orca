// @vitest-environment happy-dom

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import type { BrowserPage } from '../../../../../shared/browser/workspaces/browser-workspace-types'
import type { Repo } from '../../../../../shared/repository/repo-types'
import { buildDocPreviewDocumentIdentity } from './doc-preview-document-identity'
import { DocPreviewToolbar } from './doc-preview-toolbar'

const WORKTREE_ID = 'wt-remote-1'
const WORKTREE_ROOT = '/home/dev/repo'
const PREVIEW_ID = 'page-doc-1'
const BROWSER_WORKSPACE_ID = 'bw-1'

const initialStore = useAppStore.getState()

function seedRemoteWorkspace({
  filePath,
  worktreeRoot = WORKTREE_ROOT,
  browserUrlHistory = []
}: {
  filePath: string
  worktreeRoot?: string
  browserUrlHistory?: AppState['browserUrlHistory']
}) {
  const page: BrowserPage = {
    id: PREVIEW_ID,
    workspaceId: BROWSER_WORKSPACE_ID,
    worktreeId: WORKTREE_ID,
    url: '',
    title: 'Preview',
    loading: false,
    faviconUrl: null,
    canGoBack: false,
    canGoForward: false,
    loadError: null,
    createdAt: 0,
    docLocation: {
      kind: 'workspace-doc',
      worktreeId: WORKTREE_ID,
      filePath
    }
  }
  const convertBrowserPage = vi.fn<AppState['convertBrowserPage']>(() => page)
  const repo: Repo = {
    id: 'repo-remote-1',
    path: worktreeRoot,
    displayName: 'repo',
    badgeColor: '#000',
    addedAt: 0,
    executionHostId: 'runtime:env-1'
  }
  const worktree = makeWorktree({
    id: WORKTREE_ID,
    repoId: repo.id,
    path: worktreeRoot,
    hostId: 'runtime:env-1',
    runtimeOwnerEnvironmentId: 'env-1'
  })
  useAppStore.setState({
    repos: [repo],
    worktreesByRepo: { [repo.id]: [worktree] },
    activeWorktreeId: WORKTREE_ID,
    browserUrlHistory,
    workspaceDocHistory: [],
    browserPagesByWorkspace: {
      [BROWSER_WORKSPACE_ID]: [page]
    },
    convertBrowserPage
  })
  return convertBrowserPage
}

function renderToolbar({
  filePath,
  worktreeRoot = WORKTREE_ROOT
}: {
  filePath: string
  worktreeRoot?: string
}) {
  const onReload = vi.fn<() => void>()
  const identity = buildDocPreviewDocumentIdentity({
    filePath,
    worktreeRoot,
    hostLabel: 'remote-dev'
  })
  const view = render(
    <TooltipProvider>
      <DocPreviewToolbar
        identity={identity}
        previewId={PREVIEW_ID}
        worktreeId={WORKTREE_ID}
        history={{
          currentUrl: '',
          canGoBack: false,
          canGoForward: false,
          goBack: vi.fn(),
          goForward: vi.fn(),
          sync: vi.fn(),
          reset: vi.fn()
        }}
        onReload={onReload}
        onHardReload={vi.fn()}
        onCopyPath={vi.fn()}
        onCopyRelativePath={vi.fn()}
        onOpenSource={vi.fn()}
        onOpenExternally={vi.fn()}
        elementTools={{
          activeIntent: null,
          onStartIntent: vi.fn(),
          disabled: false,
          grabShortcutLabel: '',
          annotationCount: 0
        }}
        markupActive={false}
        onToggleMarkup={vi.fn()}
        markupDisabled={false}
      />
    </TooltipProvider>
  )
  return { ...view, onReload }
}

function getAddressInput(): HTMLInputElement {
  const input = screen.getByRole('combobox')
  if (!(input instanceof HTMLInputElement)) {
    throw new Error('Expected combobox to be an HTMLInputElement')
  }
  return input
}

function beginAddressEdit(): HTMLInputElement {
  fireEvent.click(screen.getByRole('button', { name: 'Edit address' }))
  return getAddressInput()
}

function typeAtEnd(input: HTMLInputElement, nextValue: string): void {
  const valueSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  act(() => {
    valueSetter?.call(input, nextValue)
    input.setSelectionRange(nextValue.length, nextValue.length)
    input.dispatchEvent(
      new InputEvent('input', {
        inputType: 'insertText',
        data: nextValue.slice(-1),
        bubbles: true
      })
    )
  })
}

describe('DocPreviewAddressEdit', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
  })

  afterEach(() => {
    cleanup()
    useAppStore.setState(initialStore, true)
  })

  it.each([
    {
      label: 'remote root',
      filePath: `${WORKTREE_ROOT}/Orca-UI-review-5.html`,
      expectedPrefill: './Orca-UI-review-5.html'
    },
    {
      label: 'spaced path',
      filePath: `${WORKTREE_ROOT}/My Docs/Review 5.html`,
      expectedPrefill: './My Docs/Review 5.html'
    },
    {
      label: 'nested path',
      filePath: `${WORKTREE_ROOT}/docs/review.html`,
      expectedPrefill: './docs/review.html'
    },
    {
      label: 'external absolute path',
      filePath: '/tmp/outside.html',
      expectedPrefill: '/tmp/outside.html'
    }
  ])(
    'reloads on unchanged Enter for $label without converting to a web page',
    ({ filePath, expectedPrefill }) => {
      const convertBrowserPage = seedRemoteWorkspace({ filePath })
      const { onReload } = renderToolbar({ filePath })

      const input = beginAddressEdit()
      expect(input.value).toBe(expectedPrefill)

      fireEvent.keyDown(input, { key: 'Enter' })

      expect(onReload).toHaveBeenCalledTimes(1)
      expect(convertBrowserPage).not.toHaveBeenCalled()
      expect(screen.queryByRole('combobox')).toBeNull()
    }
  )

  it('retargets sibling ./ and Windows .\\ edits and keeps rejected explicit relative paths out of web fallback', () => {
    const filePath = `${WORKTREE_ROOT}/Orca-UI-review-5.html`
    const convertBrowserPage = seedRemoteWorkspace({ filePath })
    const { onReload } = renderToolbar({ filePath })

    for (const editedPath of ['./Orca-UI-review-6.html', '.\\Orca-UI-review-6.html']) {
      convertBrowserPage.mockClear()
      const input = beginAddressEdit()
      fireEvent.change(input, { target: { value: editedPath } })
      fireEvent.keyDown(input, { key: 'Enter' })

      expect(convertBrowserPage).toHaveBeenCalledWith(
        PREVIEW_ID,
        {
          kind: 'workspace-doc',
          docLocation: {
            kind: 'workspace-doc',
            worktreeId: WORKTREE_ID,
            filePath: `${WORKTREE_ROOT}/Orca-UI-review-6.html`
          }
        },
        undefined
      )
      expect(onReload).not.toHaveBeenCalled()
    }

    const input = beginAddressEdit()
    convertBrowserPage.mockClear()
    for (const rejectedPath of ['./../escape.html', './x.html#sec']) {
      fireEvent.change(input, { target: { value: rejectedPath } })
      fireEvent.keyDown(input, { key: 'Enter' })

      expect(convertBrowserPage).not.toHaveBeenCalled()
      expect(onReload).not.toHaveBeenCalled()
      expect(screen.getByRole('combobox')).toBe(input)
    }
  })

  it('exits edit mode on a single Escape when unchanged and reverts then exits after a suppressed edit', () => {
    const filePath = `${WORKTREE_ROOT}/Orca-UI-review-5.html`
    seedRemoteWorkspace({ filePath })
    renderToolbar({ filePath })

    const unchangedInput = beginAddressEdit()
    expect(unchangedInput.getAttribute('aria-expanded')).toBe('false')
    fireEvent.keyDown(unchangedInput, { key: 'Escape' })
    expect(screen.queryByRole('combobox')).toBeNull()

    const editedInput = beginAddressEdit()
    fireEvent.change(editedInput, { target: { value: './foo.html' } })
    fireEvent.keyDown(editedInput, { key: 'Escape' })
    expect(getAddressInput().value).toBe('./Orca-UI-review-5.html')
    fireEvent.keyDown(getAddressInput(), { key: 'Escape' })
    expect(screen.queryByRole('combobox')).toBeNull()
  })

  it('triggers inline completion for web URLs on real insertText typing while suppressing explicit document paths', () => {
    const filePath = `${WORKTREE_ROOT}/Orca-UI-review-5.html`
    seedRemoteWorkspace({
      filePath,
      browserUrlHistory: [
        {
          url: 'https://example.com/',
          normalizedUrl: 'https://example.com/',
          title: 'Example',
          lastVisitedAt: 2000,
          visitCount: 5
        },
        {
          url: 'https://orca-ui-review-5.html/',
          normalizedUrl: 'https://orca-ui-review-5.html/',
          title: 'orca-ui-review-5.html',
          lastVisitedAt: 1000,
          visitCount: 2
        }
      ]
    })
    renderToolbar({ filePath })

    const input = beginAddressEdit()
    expect(input.getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByRole('listbox')).toBeNull()

    // Positive control: real insertText typing at the end completes a web host from history.
    typeAtEnd(input, 'ex')
    expect(input.value).toBe('example.com')
    expect(input.selectionStart).toBe(2)
    expect(input.selectionEnd).toBe(11)
    expect(input.getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByRole('listbox')).toBeTruthy()

    // Explicit document query stays unsuggested and uncompleted.
    typeAtEnd(input, './Orca')
    expect(input.value).toBe('./Orca')
    expect(input.getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByRole('listbox')).toBeNull()
  })

  it('reloads Windows documents across separator spelling and case while converting distinct Windows, case-distinct POSIX, and NFC/NFD-distinct POSIX paths', () => {
    const windowsRoot = 'C:\\repo'
    const storedWindowsPath = 'C:/repo/docs/review.html'
    const convertWindows = seedRemoteWorkspace({
      filePath: storedWindowsPath,
      worktreeRoot: windowsRoot
    })
    const { onReload: onReloadWindows } = renderToolbar({
      filePath: storedWindowsPath,
      worktreeRoot: windowsRoot
    })

    for (const sameDocPath of ['.\\docs\\review.html', '.\\docs\\Review.html']) {
      const sameDocInput = beginAddressEdit()
      fireEvent.change(sameDocInput, { target: { value: sameDocPath } })
      fireEvent.keyDown(sameDocInput, { key: 'Enter' })
      expect(screen.queryByRole('combobox')).toBeNull()
    }

    expect(onReloadWindows).toHaveBeenCalledTimes(2)
    expect(convertWindows).not.toHaveBeenCalled()

    const otherDocInput = beginAddressEdit()
    fireEvent.change(otherDocInput, { target: { value: '.\\docs\\other.html' } })
    fireEvent.keyDown(otherDocInput, { key: 'Enter' })

    expect(convertWindows).toHaveBeenCalledWith(
      PREVIEW_ID,
      {
        kind: 'workspace-doc',
        docLocation: {
          kind: 'workspace-doc',
          worktreeId: WORKTREE_ID,
          filePath: 'C:\\repo\\docs\\other.html'
        }
      },
      undefined
    )
    expect(onReloadWindows).toHaveBeenCalledTimes(2)

    cleanup()
    const posixPath = `${WORKTREE_ROOT}/docs/review.html`
    const convertPosix = seedRemoteWorkspace({ filePath: posixPath })
    const { onReload: onReloadPosix } = renderToolbar({ filePath: posixPath })

    const caseDistinctPosixInput = beginAddressEdit()
    fireEvent.change(caseDistinctPosixInput, { target: { value: './docs/Review.html' } })
    fireEvent.keyDown(caseDistinctPosixInput, { key: 'Enter' })

    expect(convertPosix).toHaveBeenCalledWith(
      PREVIEW_ID,
      {
        kind: 'workspace-doc',
        docLocation: {
          kind: 'workspace-doc',
          worktreeId: WORKTREE_ID,
          filePath: `${WORKTREE_ROOT}/docs/Review.html`
        }
      },
      undefined
    )
    expect(onReloadPosix).not.toHaveBeenCalled()

    cleanup()
    const nfcPosixPath = `${WORKTREE_ROOT}/caf\u00e9.html`
    const nfdPosixPath = `${WORKTREE_ROOT}/cafe\u0301.html`
    const convertNfdPosix = seedRemoteWorkspace({ filePath: nfcPosixPath })
    const { onReload: onReloadNfdPosix } = renderToolbar({ filePath: nfcPosixPath })

    const nfdPosixInput = beginAddressEdit()
    fireEvent.change(nfdPosixInput, { target: { value: './cafe\u0301.html' } })
    fireEvent.keyDown(nfdPosixInput, { key: 'Enter' })

    expect(convertNfdPosix).toHaveBeenCalledWith(
      PREVIEW_ID,
      {
        kind: 'workspace-doc',
        docLocation: {
          kind: 'workspace-doc',
          worktreeId: WORKTREE_ID,
          filePath: nfdPosixPath
        }
      },
      undefined
    )
    expect(onReloadNfdPosix).not.toHaveBeenCalled()
  })
})
