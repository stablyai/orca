import React, { useCallback, useEffect, useSyncExternalStore } from 'react'
import { History } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { uiDateTimeFormat } from '@/i18n/ui-intl-formatters'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { getDiskBaselineSignature } from '#shared/file-write/disk-baseline-signature'
import { basename } from '@/lib/path'
import { downloadNativeChatBlob } from '@/components/native-chat/media/files/native-chat-attachment-save'
import type { FileContent } from '../loading/editor-panel-content-types'
import {
  discardOfferedCopy,
  discardUnsavedCopy,
  offeredUnsavedCopy,
  restoreUnsavedCopy,
  subscribeUnsavedCopies
} from './web-unsaved-copies'
import type { UnsavedCopy } from './web-unsaved-copy-storage'

type Props = {
  file: OpenFile
  /** What the editor read; undefined while it reads. */
  fileContent: FileContent | undefined
  children: React.JSX.Element
}

/** Above a file on the web: offers the unsaved text this browser kept of it. */
export function UnsavedCopyOffer(props: Props): React.JSX.Element {
  return isWebClientLocation() ? <WebUnsavedCopyOffer {...props} /> : props.children
}

/** The text on disk, only when the read brought all of it. */
function textOnDisk(content: FileContent | undefined): string | null {
  return content && !content.loadError && !content.isBinary && !content.csvPreview
    ? content.content
    : null
}

function WebUnsavedCopyOffer({ file, fileContent, children }: Props): React.JSX.Element {
  const copy = useSyncExternalStore(
    subscribeUnsavedCopies,
    useCallback(() => offeredUnsavedCopy(file), [file])
  )
  const onDisk = textOnDisk(fileContent)
  const isOnDisk = copy !== null && copy.content === onDisk && fileContent?.isStale !== true
  useEffect(() => {
    if (copy && isOnDisk) {
      discardUnsavedCopy(copy)
    }
  }, [copy, isOnDisk])
  const offered = isOnDisk ? null : copy
  // The same elements with and without an offer, so the editor below stays mounted.
  return (
    <div className={offered ? 'flex h-full min-h-0 flex-1 flex-col' : 'contents'}>
      {offered ? (
        <OfferBanner
          file={file}
          copy={offered}
          isRead={fileContent !== undefined}
          canEdit={
            file.readOnly !== true &&
            file.csvPreviewOnly !== true &&
            !fileContent?.csvPreview &&
            !fileContent?.isBinary &&
            !fileContent?.readOnly
          }
          isChangedOnDisk={
            offered.isBehind === true ||
            (onDisk !== null &&
              offered.diskSignature !== undefined &&
              getDiskBaselineSignature(onDisk) !== offered.diskSignature)
          }
        />
      ) : null}
      <div className={offered ? 'flex min-h-0 flex-1 flex-col' : 'contents'}>{children}</div>
    </div>
  )
}

function OfferBanner({
  file,
  copy,
  isRead,
  canEdit,
  isChangedOnDisk
}: {
  file: OpenFile
  copy: UnsavedCopy
  isRead: boolean
  canEdit: boolean
  isChangedOnDisk: boolean
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div
      role="status"
      className="flex flex-wrap items-center gap-y-1.5 border-b border-border bg-muted/50 px-4 py-2 text-xs"
    >
      <div className="flex min-w-0 grow basis-80 items-center gap-2">
        <History className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="min-w-0 font-medium text-foreground">
          {t(
            'components.editor.unsavedCopy.found',
            'This browser kept unsaved text of this file from {{time}}.',
            {
              time: uiDateTimeFormat({ dateStyle: 'medium', timeStyle: 'short' }).format(
                copy.savedAt
              )
            }
          )}
          {isChangedOnDisk ? (
            <span className="font-normal text-muted-foreground">
              {' '}
              {t(
                'components.editor.unsavedCopy.changedSince',
                'The file has changed on disk since then.'
              )}
            </span>
          ) : null}
        </span>
      </div>
      <div className="flex items-center gap-1 pl-5.5">
        {canEdit ? (
          <Button
            type="button"
            size="xs"
            variant="outline"
            disabled={!isRead}
            onClick={() => void restoreUnsavedCopy(file, copy, isChangedOnDisk)}
          >
            {t('components.editor.unsavedCopy.restore', 'Restore')}
          </Button>
        ) : (
          <Button
            type="button"
            size="xs"
            variant="outline"
            onClick={() =>
              downloadNativeChatBlob(
                new Blob([copy.content], { type: 'text/plain;charset=utf-8' }),
                basename(copy.filePath)
              )
            }
          >
            {t('components.editor.unsavedCopy.download', 'Download text')}
          </Button>
        )}
        <Button
          type="button"
          size="xs"
          variant="ghost"
          onClick={() => void discardOfferedCopy(copy)}
        >
          {t('components.editor.unsavedCopy.discard', 'Discard')}
        </Button>
      </div>
    </div>
  )
}
