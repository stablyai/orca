import { ChevronRight, File } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { useTranslate } from '@/i18n/use-translate'
import type {
  CnbReviewFile,
  CnbReviewFilesArgs
} from '../../../../../../shared/source-control/hosted-review/cnb-review-configuration'

export function CnbReviewFiles({
  repoId,
  repoPath,
  repoOwnerExecutionHostId,
  worktreePath,
  number,
  reviewUrl
}: CnbReviewFilesArgs): React.JSX.Element | null {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const [files, setFiles] = useState<CnbReviewFile[] | null>()
  const read = window.api.cnbReview?.files

  useEffect(() => {
    if (!open || !read) {
      return
    }
    let current = true
    void read({ repoId, repoPath, repoOwnerExecutionHostId, worktreePath, number, reviewUrl }).then(
      (result) => {
        if (current) {
          setFiles(result)
        }
      },
      () => {
        if (current) {
          setFiles(null)
        }
      }
    )
    return () => {
      current = false
    }
  }, [open, read, repoId, repoPath, repoOwnerExecutionHostId, worktreePath, number, reviewUrl])

  if (!read) {
    return null
  }
  return (
    <section className="border-b border-border">
      <Collapsible
        open={open}
        onOpenChange={(value) => {
          setFiles(undefined)
          setOpen(value)
        }}
      >
        <CollapsibleTrigger variant="full-bleed-row">
          <span className="flex items-center gap-2 px-3 text-xs">
            <ChevronRight
              aria-hidden="true"
              className="size-3 text-muted-foreground group-data-[state=open]:rotate-90"
            />
            {t('cnbReview.files.title', 'Changed files')}
          </span>
        </CollapsibleTrigger>
        <CollapsibleContent>
          <div className="pb-2 text-xs">
            {files?.length ? (
              <ul className="max-h-48 overflow-auto scrollbar-sleek">
                {files.map(({ filename }) => (
                  <li
                    key={filename}
                    className="flex min-w-0 items-center gap-2 px-3 py-1"
                    title={filename}
                  >
                    <File aria-hidden="true" className="size-3 shrink-0 text-muted-foreground" />
                    <span className="truncate">{filename}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="px-3 py-1 text-muted-foreground">
                {files === undefined
                  ? t('cnbReview.files.loading', 'Loading changed files…')
                  : files === null
                    ? t(
                        'cnbReview.files.unavailable',
                        'Could not load changed files. Reopen to retry.'
                      )
                    : t('cnbReview.files.empty', 'No changed files')}
              </p>
            )}
          </div>
        </CollapsibleContent>
      </Collapsible>
    </section>
  )
}
