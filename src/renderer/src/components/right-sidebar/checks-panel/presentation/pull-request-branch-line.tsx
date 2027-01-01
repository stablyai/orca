import { ArrowRight } from 'lucide-react'
import { toast } from 'sonner'
import {
  issueCopiedMessage,
  issueCopyFailedMessage
} from '@/components/clipboard/issue-copy-target-messages'
import { MiddleTruncatedName } from '@/components/sidebar/workspace-creation/base-ref-update/local-base-ref-not-updated-card'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'

const LONG_BASE_LENGTH = 14

function copyBranchName(name: string): void {
  void window.api.ui.writeClipboardText(name).then(
    () => toast.success(issueCopiedMessage('branchName')),
    () => toast.error(issueCopyFailedMessage('branchName'))
  )
}

function FullName({
  name,
  boundary,
  children
}: {
  name: string
  boundary: Element | null
  children: React.JSX.Element
}): React.JSX.Element {
  return (
    <Tooltip>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent
        side="bottom"
        align="start"
        sideOffset={4}
        collisionBoundary={boundary}
        collisionPadding={4}
        className="max-w-(--radix-tooltip-content-available-width) wrap-anywhere"
      >
        {name}
      </TooltipContent>
    </Tooltip>
  )
}

/** Head and base on one line; a long base takes a second line in a narrow panel. */
export function PullRequestBranchLine({
  head,
  base,
  boundary
}: {
  head: string
  base: string | null
  boundary: Element | null
}): React.JSX.Element {
  const t = useTranslate()
  const wraps = base !== null && base.length > LONG_BASE_LENGTH
  return (
    <div className="@container text-[13px] leading-5 text-muted-foreground">
      <div
        className={cn(
          'flex items-center gap-x-2 gap-y-1',
          wraps && '@max-[340px]:grid @max-[340px]:grid-cols-[14px_minmax(0,1fr)]'
        )}
      >
        <FullName name={head} boundary={boundary}>
          <button
            type="button"
            aria-label={`${t('gitGraph.copyBranch', 'Copy branch name')}: ${head}`}
            className={cn(
              'flex min-w-0 cursor-pointer rounded outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50',
              wraps &&
                '@max-[340px]:col-span-2 @max-[340px]:justify-self-start @max-[340px]:max-w-full'
            )}
            onClick={() => copyBranchName(head)}
          >
            <MiddleTruncatedName name={head} />
          </button>
        </FullName>
        {base && (
          <>
            <ArrowRight aria-hidden className="size-3.5 shrink-0" />
            <FullName name={base} boundary={boundary}>
              {/* Focusable so the keyboard opens the full name's tooltip too. */}
              <span
                tabIndex={0}
                className={cn(
                  'flex max-w-1/2 min-w-0 shrink-0 rounded outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50',
                  wraps && '@max-[340px]:max-w-full @max-[340px]:justify-self-start'
                )}
              >
                <MiddleTruncatedName name={base} />
              </span>
            </FullName>
          </>
        )}
      </div>
    </div>
  )
}
