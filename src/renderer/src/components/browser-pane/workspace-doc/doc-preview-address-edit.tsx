import { useCallback, useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import BrowserAddressBar from '@/components/browser-pane/assemble-chrome/address-bar/BrowserAddressBar'
import { runOnFieldLeave } from '@/components/ui/run-on-field-leave'
import { resolveBrowserAddressBarSubmission } from '@/components/browser-pane/navigate/browser-address-bar-navigation'
import { translate } from '@/i18n/i18n'
import { convertBrowserPageToWorkspaceDoc } from '@/lib/browser/documents/file-preview-page-conversion'
import { resolveTypedWorkspaceDocAddress } from '@/lib/browser/documents/workspace-doc-address-input'
import { findWorkspaceShowingDoc } from '@/lib/browser/documents/workspace-doc-tab-lookup'
import { useAppStore } from '@/store/index'
import { isAbsoluteFilesystemPathInput } from '../../../../../shared/browser/navigation/browser-file-path-url'
import { browserPageDocLocationsEqual } from '../../../../../shared/browser/workspaces/browser-page-doc-location'
import type { BrowserPageDocLocation } from '../../../../../shared/browser/workspaces/browser-workspace-types'
import {
  isWindowsAbsolutePathLike,
  normalizeRuntimePathForLocalPlatform
} from '../../../../../shared/file-access/cross-platform-path'
import { withoutPastedWindowsPathWrapping } from '#shared/file-access/typed-wsl-host-path'
import { DocPreviewDocumentChip } from './doc-preview-document-chip'
import type { DocPreviewDocumentIdentity } from './doc-preview-document-identity'

function isExplicitRelativeDocPath(input: string): boolean {
  return input.startsWith('./') || input.startsWith('.\\')
}

// Keep POSIX byte-exact (including NFC vs NFD) and fold Windows/WSL path syntax only for Windows paths.
// A tab open under the exact target path wins: Windows directories can be case-sensitive.
function isSameWorkspaceDocTarget(
  target: BrowserPageDocLocation,
  worktreeId: string,
  currentFilePath: string
): boolean {
  if (
    browserPageDocLocationsEqual(target, {
      kind: 'workspace-doc',
      worktreeId,
      filePath: currentFilePath
    })
  ) {
    return true
  }
  return (
    target.worktreeId === worktreeId &&
    isWindowsAbsolutePathLike(target.filePath) &&
    isWindowsAbsolutePathLike(currentFilePath) &&
    normalizeRuntimePathForLocalPlatform(target.filePath, 'win32') ===
      normalizeRuntimePathForLocalPlatform(currentFilePath, 'win32') &&
    findWorkspaceShowingDoc(useAppStore.getState(), target) === null
  )
}

/** Edit the workspace-relative path in place; successful web URL conversion replaces this pane, while refusal leaves it mounted. */
export function DocPreviewAddressEdit({
  identity,
  previewId,
  worktreeId,
  onReload
}: {
  identity: DocPreviewDocumentIdentity
  previewId: string
  worktreeId: string
  onReload: () => void
}): React.JSX.Element {
  const [editing, setEditing] = useState(false)
  const [value, setValue] = useState('')
  const inputRef = useRef<HTMLInputElement | null>(null)
  const dismissSuggestionsRef = useRef<(() => void) | null>(null)
  const exitTimerRef = useRef<number | null>(null)

  const displayPath = `${identity.directoryPrefix}${identity.fileName}`
  const editableAddress =
    displayPath !== identity.absolutePath && !isAbsoluteFilesystemPathInput(displayPath)
      ? `./${displayPath}`
      : identity.absolutePath

  const beginEdit = useCallback((): void => {
    setValue(editableAddress)
    setEditing(true)
  }, [editableAddress])

  const suppressSuggestionsForQuery = useCallback(
    (query: string): boolean => {
      if (query === editableAddress || query === identity.absolutePath) {
        return true
      }
      const trimmed = withoutPastedWindowsPathWrapping(query.trim())
      return isExplicitRelativeDocPath(trimmed) || isAbsoluteFilesystemPathInput(trimmed)
    },
    [editableAddress, identity.absolutePath]
  )

  const exitEdit = useCallback((): void => {
    if (exitTimerRef.current !== null) {
      window.clearTimeout(exitTimerRef.current)
      exitTimerRef.current = null
    }
    setEditing(false)
  }, [])

  useEffect(() => {
    if (!editing) {
      return
    }
    const input = inputRef.current
    input?.focus()
    input?.select()
    return () => {
      if (exitTimerRef.current !== null) {
        window.clearTimeout(exitTimerRef.current)
        exitTimerRef.current = null
      }
    }
  }, [editing])

  const navigateToUrl = useCallback(
    (url: string): void => {
      // Suggestion clicks bypass typed-input validation; file: would read a remote document path on this machine.
      if (url.startsWith('file:')) {
        toast.error(
          translate(
            'auto.components.browser.pane.BrowserPane.fileUrlUnsupported',
            'This browser tab cannot open local files. Use "Open in Orca Browser" on the file instead.'
          )
        )
        // A pick blurs the bar; refocus so a refused one keeps the typed address.
        inputRef.current?.focus()
        return
      }
      const converted = useAppStore.getState().convertBrowserPage(previewId, { kind: 'web', url })
      if (!converted) {
        exitEdit()
      }
    },
    [exitEdit, previewId]
  )

  const openWorkspaceDoc = useCallback(
    (docLocation: BrowserPageDocLocation): void => {
      if (isSameWorkspaceDocTarget(docLocation, worktreeId, identity.absolutePath)) {
        onReload()
      } else {
        convertBrowserPageToWorkspaceDoc(previewId, docLocation)
      }
      exitEdit()
    },
    [exitEdit, identity.absolutePath, onReload, previewId, worktreeId]
  )

  const submit = useCallback((): void => {
    const typed = inputRef.current?.value ?? ''
    if (typed === editableAddress || typed === identity.absolutePath) {
      exitEdit()
      onReload()
      return
    }
    const isExplicitRelative = isExplicitRelativeDocPath(typed.trim())
    // Workspace paths retarget the preview or activate the document’s existing tab.
    const docTarget = resolveTypedWorkspaceDocAddress(useAppStore.getState(), worktreeId, typed)
    if (docTarget.status === 'workspace-doc') {
      openWorkspaceDoc(docTarget.docLocation)
      return
    }
    if (docTarget.status === 'unsupported') {
      toast.error(docTarget.message)
      return
    }
    // Keep rejected explicit relative paths in edit mode rather than falling through to web search.
    if (isExplicitRelative) {
      return
    }
    const submission = resolveBrowserAddressBarSubmission(typed, {
      allowFileUrls: false
    })
    if (submission.status === 'navigate') {
      navigateToUrl(submission.url)
      return
    }
    toast.error(submission.loadError.description)
  }, [
    editableAddress,
    exitEdit,
    identity.absolutePath,
    navigateToUrl,
    onReload,
    openWorkspaceDoc,
    worktreeId
  ])

  if (!editing) {
    return <DocPreviewDocumentChip identity={identity} onBeginEdit={beginEdit} />
  }

  return (
    <div
      className="flex min-w-0 flex-1"
      onBlur={(event) => {
        // Blur precedes suggestion clicks; defer exit so unmount cannot swallow the commit.
        if (event.currentTarget.contains(event.relatedTarget as Node | null)) {
          return
        }
        const scheduleExit = (): void => {
          if (exitTimerRef.current !== null) {
            window.clearTimeout(exitTimerRef.current)
          }
          exitTimerRef.current = window.setTimeout(() => setEditing(false), 200)
        }
        if (event.target instanceof HTMLElement) {
          runOnFieldLeave(event.target, scheduleExit)
        } else {
          scheduleExit()
        }
      }}
      onFocus={() => {
        if (exitTimerRef.current !== null) {
          window.clearTimeout(exitTimerRef.current)
          exitTimerRef.current = null
        }
      }}
    >
      <BrowserAddressBar
        pageId={previewId}
        value={value}
        committedValue={editableAddress}
        suppressSuggestionsForQuery={suppressSuggestionsForQuery}
        onLeave={exitEdit}
        onChange={setValue}
        onSubmit={submit}
        onNavigate={navigateToUrl}
        onOpenWorkspaceDoc={openWorkspaceDoc}
        inputRef={inputRef}
        dismissSuggestionsRef={dismissSuggestionsRef}
      />
    </div>
  )
}
