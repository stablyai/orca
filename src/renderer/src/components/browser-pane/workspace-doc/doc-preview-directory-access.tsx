import { useCallback, useRef, useState, type RefObject } from 'react'
import { AlertCircle, Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import type { DocPreviewFileFailure } from '../../../../../shared/document-preview/doc-preview-scheme'
import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'

function requestedDirectory(relativePath: string): string {
  const separator = relativePath.lastIndexOf('/')
  return separator === -1 ? '.' : relativePath.slice(0, separator)
}

function requestedDirectoryLabel(relativePath: string, worktreeRoot: string | null): string {
  const directory = requestedDirectory(relativePath)
  return directory === '.' && worktreeRoot ? worktreeRoot : directory
}

function reportAuthorizationFailure(): void {
  toast.error(
    translate(
      'auto.components.editor.HtmlDocPreview.directoryAuthorizationFailed',
      'Could not allow access to this directory.'
    )
  )
}

/** Batch blocked folders into one decision granting exactly the displayed set; sequential banners encourage indiscriminate approval. */
export function useDocPreviewDirectoryAccess({
  grantId,
  reloadRef
}: {
  grantId: string | null
  reloadRef: RefObject<(() => void) | null>
}): {
  requests: DocPreviewFileFailure[]
  busy: boolean
  offer: (failure: DocPreviewFileFailure) => void
  reset: () => void
  dismiss: () => void
  allow: (remember: boolean) => Promise<void>
} {
  // Dismiss must fence same-batch offers synchronously; a state update is visible one render too late.
  const requestsByDirectoryRef = useRef(new Map<string, DocPreviewFileFailure>())
  const [, setRequestsVersion] = useState(0)
  const [busy, setBusy] = useState(false)
  const dismissedDirectoriesRef = useRef(new Set<string>())
  const offer = useCallback((failure: DocPreviewFileFailure) => {
    const directory = requestedDirectory(failure.relativePath)
    if (
      dismissedDirectoriesRef.current.has(directory) ||
      requestsByDirectoryRef.current.has(directory)
    ) {
      return
    }
    requestsByDirectoryRef.current.set(directory, failure)
    setRequestsVersion((version) => version + 1)
  }, [])
  const reset = useCallback(() => {
    requestsByDirectoryRef.current = new Map()
    dismissedDirectoriesRef.current.clear()
    setBusy(false)
    setRequestsVersion((version) => version + 1)
  }, [])
  const dismiss = useCallback(() => {
    for (const directory of requestsByDirectoryRef.current.keys()) {
      dismissedDirectoriesRef.current.add(directory)
    }
    requestsByDirectoryRef.current = new Map()
    setRequestsVersion((version) => version + 1)
  }, [])
  const allow = useCallback(
    async (remember: boolean) => {
      const pending = [...requestsByDirectoryRef.current.values()]
      if (pending.length === 0 || !grantId || busy) {
        return
      }
      setBusy(true)
      try {
        for (const failure of pending) {
          if (
            !(await window.api.docPreview.authorizeDirectory(
              grantId,
              failure.relativePath,
              remember
            ))
          ) {
            reportAuthorizationFailure()
            return
          }
        }
        requestsByDirectoryRef.current = new Map()
        setRequestsVersion((version) => version + 1)
        reloadRef.current?.()
      } catch {
        reportAuthorizationFailure()
      } finally {
        setBusy(false)
      }
    },
    [busy, grantId, reloadRef]
  )
  return {
    requests: [...requestsByDirectoryRef.current.values()],
    busy,
    offer,
    reset,
    dismiss,
    allow
  }
}

const MAX_NAMED_FOLDERS = 3

function requestedFolderSentence(labels: string[], t: Translate = translate): string {
  if (labels.length === 1) {
    return t(
      'auto.components.editor.HtmlDocPreview.directoryAccessRequest',
      'This preview wants to read files in {{path}}.',
      { path: labels[0] }
    )
  }
  const named = labels.slice(0, MAX_NAMED_FOLDERS)
  const remainder = labels.length - named.length
  const folders =
    remainder > 0
      ? t(
          'auto.components.editor.HtmlDocPreview.directoryAccessRequestOverflow',
          '{{folders}}, and {{count}} more',
          { folders: named.join(', '), count: remainder }
        )
      : `${named.slice(0, -1).join(', ')} and ${named.at(-1)}`
  return t(
    'auto.components.editor.HtmlDocPreview.directoryAccessRequestMultiple',
    'This preview wants to read files in {{folders}}.',
    { folders }
  )
}

export function DocPreviewDirectoryAccessBanner({
  requests,
  busy,
  worktreeRoot,
  onDismiss,
  onAllow
}: {
  requests: DocPreviewFileFailure[]
  busy: boolean
  worktreeRoot: string | null
  onDismiss: () => void
  onAllow: (remember: boolean) => Promise<void>
}): React.JSX.Element {
  const t = useTranslate()
  const labels = requests.map((request) =>
    requestedDirectoryLabel(request.relativePath, worktreeRoot)
  )
  return (
    <div className="flex shrink-0 items-center gap-2 border-b px-2 py-1 text-xs" role="status">
      <AlertCircle className="size-3.5 shrink-0 text-muted-foreground" />
      {/* The title carries every folder in full, for when the sentence truncates past three. */}
      <span className="min-w-0 flex-1 text-muted-foreground" title={labels.join('\n')}>
        {requestedFolderSentence(labels, t)}
      </span>
      <Button type="button" variant="ghost" size="xs" disabled={busy} onClick={onDismiss}>
        {t('auto.components.editor.HtmlDocPreview.dismissAccessRequest', 'Dismiss')}
      </Button>
      {/* Remembered per host and workspace; Settings > Browser lists and forgets them. */}
      <Button
        type="button"
        variant="outline"
        size="xs"
        disabled={busy}
        onClick={() => void onAllow(true)}
      >
        {t('auto.components.editor.HtmlDocPreview.alwaysAllowDirectory', 'Always allow')}
      </Button>
      <Button type="button" size="xs" disabled={busy} onClick={() => void onAllow(false)}>
        {busy ? <Loader2 className="size-3 animate-spin" /> : null}
        {labels.length === 1
          ? t('auto.components.editor.HtmlDocPreview.allowDirectory', 'Allow folder')
          : t('auto.components.editor.HtmlDocPreview.allowDirectories', 'Allow {{count}} folders', {
              count: labels.length
            })}
      </Button>
    </div>
  )
}
