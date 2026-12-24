// @protected-copy: drawn inside the approval card's SecuritySurface.
import type React from 'react'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { isPlanApprovalSubject } from '../../../../../shared/agent-session/requests/prompts/agent-session-approval-subject'
import type { ChatApproval } from '../../../../../shared/native-chat/input/native-chat-interactive-prompt'
import { NativeChatCodeBlock } from '../markdown/code/NativeChatCodeBlock'
import { NativeChatMarkdown } from '../markdown/NativeChatMarkdown'
import { NativeChatApprovalDetail } from './NativeChatApprovalDetail'
import { NativeChatUrlTarget } from './NativeChatUrlRequest'

/** A quiet card's clamped detail; `text` is null when the card draws its detail in full. */
type ApprovalQuietDetail = { text: string | null; otherArguments: string | null; open: boolean }

type ElementRef = React.RefObject<HTMLDivElement | null>

/** What an approval is about, between its title and its choices. */
export function NativeChatApprovalContext({
  approval,
  countdown,
  neededPath,
  newerSubject,
  quiet,
  joined,
  stacked,
  contentId,
  contentRef,
  children
}: {
  approval: ChatApproval
  countdown: string | undefined
  neededPath: string | null
  /** The subject comes from a newer Orca, so only the card's cancel answers it. */
  newerSubject: boolean
  quiet: boolean
  joined: boolean
  stacked: boolean
  contentId: string
  contentRef: ElementRef
  /** The request itself. */
  children: React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div
      ref={contentRef}
      id={contentId}
      data-native-chat-approval-content="true"
      tabIndex={0}
      // The dock fit must leave two lines of the request in view (or all of it, if shorter).
      data-native-chat-dock-floor-lines={stacked ? undefined : 2}
      className={cn(
        'min-h-0 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring',
        // Joined: the dock's frame scrolls, so the content never nests a scroller.
        joined ? 'shrink-0' : 'max-h-72 shrink overflow-auto scrollbar-sleek',
        // Quiet: under the title, as a folded row's lines sit under its own.
        quiet ? 'space-y-1.5 pl-5 text-chat-foreground-faint' : 'space-y-2 text-muted-foreground'
      )}
    >
      {countdown ? <p className="tabular-nums">{countdown}</p> : null}
      {approval.description ? (
        <p className="whitespace-pre-wrap break-words">{approval.description}</p>
      ) : null}
      {approval.decisionReason ? (
        <p className="whitespace-pre-wrap break-words">
          <span className={cn('font-medium', quiet ? 'text-chat-foreground' : 'text-foreground')}>
            {t('components.native-chat.approval.reason', 'Reason')}:{' '}
          </span>
          {approval.decisionReason}
        </p>
      ) : null}
      {neededPath ? (
        <p className="break-words">
          <span className={cn('font-medium', quiet ? 'text-chat-foreground' : 'text-foreground')}>
            {t('components.native-chat.approval.needsAccess', 'Needs access to')}:{' '}
          </span>
          <span className="font-mono">{neededPath}</span>
        </p>
      ) : null}
      {children}
      {newerSubject ? (
        <p data-native-chat-approval-needs-newer-orca="true" className="break-words">
          {t(
            'components.native-chat.approval.needsNewerOrca',
            'This request needs a newer version of Orca.'
          )}
        </p>
      ) : null}
    </div>
  )
}

/** The request itself: a plan, a page to open, a quiet card's clamped detail, or the full detail. */
export function NativeChatApprovalRequest({
  approval,
  url,
  quietDetail,
  quietDetailRef,
  quietOtherArgumentsRef,
  scrollContainerRef
}: {
  approval: ChatApproval
  /** The page a sign-in request opens. */
  url: string | null
  quietDetail: ApprovalQuietDetail
  quietDetailRef: ElementRef
  quietOtherArgumentsRef: ElementRef
  scrollContainerRef: ElementRef
}): React.JSX.Element | null {
  const t = useTranslate()
  return isPlanApprovalSubject(approval.subject) ? (
    <div data-native-chat-approval-plan="true">
      <NativeChatMarkdown
        content={approval.subject.text}
        variant="document"
        className="text-sm text-chat-foreground"
        renderCodeBlock={NativeChatCodeBlock}
        linkifyFilePaths
      />
      {approval.subject.filePath ? (
        <p className="mt-2 break-all">
          <span className="font-medium text-foreground">
            {t('components.native-chat.approval.plan.file', 'Plan file')}:{' '}
          </span>
          <span className="font-mono">{approval.subject.filePath}</span>
        </p>
      ) : null}
    </div>
  ) : url !== null ? (
    <NativeChatUrlTarget url={url} />
  ) : quietDetail.text !== null ? (
    <>
      <div
        ref={quietDetailRef}
        data-native-chat-approval-detail="true"
        data-native-chat-code-content
        className={cn(
          'whitespace-pre-wrap break-words font-mono text-chat-code text-chat-code-foreground',
          !quietDetail.open && 'line-clamp-3'
        )}
      >
        {quietDetail.text}
      </div>
      {quietDetail.otherArguments !== null ? (
        <div
          ref={quietOtherArgumentsRef}
          className={cn(
            'break-words font-mono text-chat-code',
            !quietDetail.open && 'line-clamp-2'
          )}
        >
          {quietDetail.otherArguments}
        </div>
      ) : null}
    </>
  ) : approval.detail ? (
    <NativeChatApprovalDetail detail={approval.detail} scrollContainerRef={scrollContainerRef} />
  ) : null
}
