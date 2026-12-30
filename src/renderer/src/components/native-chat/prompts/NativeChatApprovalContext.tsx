// @protected-copy: drawn inside the approval card's SecuritySurface.
import { useContext } from 'react'
import type React from 'react'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { isPlanApprovalSubject } from '../../../../../shared/agent-session/requests/prompts/agent-session-approval-subject'
import type { ChatApproval } from '../../../../../shared/native-chat/input/native-chat-interactive-prompt'
import { NATIVE_CHAT_QUOTE_SOURCE_PROPS } from '#shared/native-chat/input/quotes/native-chat-quote-selection'
import { NativeChatCodeBlock } from '../markdown/code/NativeChatCodeBlock'
import { NativeChatMarkdown } from '../markdown/NativeChatMarkdown'
import { NativeChatInSubagentSheet } from '../subagents/native-chat-subagent-sheet-context'
import {
  repeatsApprovalChangeFile,
  type NativeChatApprovalChange as Change
} from '#shared/native-chat/input/native-chat-approval-change'
import { NativeChatApprovalChange } from './NativeChatApprovalChange'
import { NativeChatApprovalDetail } from './NativeChatApprovalDetail'
import { NativeChatUrlTarget } from './NativeChatUrlRequest'

/** A quiet card's clamped detail; `text` is null when the card draws its detail in full. */
type ApprovalQuietDetail = {
  text: string | null
  otherArguments: string | null
  open: boolean
  change: Change | null
}

type ElementRef = React.RefObject<HTMLDivElement | null>

/** What an approval is about, between its title and its choices. */
export function NativeChatApprovalContext({
  approval,
  change,
  countdown,
  neededPath,
  newerSubject,
  quiet,
  roomy,
  joined,
  stacked,
  contentId,
  contentRef,
  children
}: {
  approval: ChatApproval
  /** The change its request previews. */
  change: Change | null
  countdown: string | undefined
  neededPath: string | null
  /** The subject comes from a newer Orca, so only the card's cancel answers it. */
  newerSubject: boolean
  quiet: boolean
  /** Has the space to set its parts apart. */
  roomy: boolean
  joined: boolean
  stacked: boolean
  contentId: string
  contentRef: ElementRef
  /** The request itself. */
  children: React.ReactNode
}): React.JSX.Element {
  const inSheet = useContext(NativeChatInSubagentSheet)
  const t = useTranslate()
  return (
    <div
      ref={contentRef}
      id={contentId}
      data-native-chat-approval-content="true"
      tabIndex={0}
      // Lines of the request the dock fit keeps in view (or all of it, if shorter): with a
      // description above a padded command, fewer than five would hide the command being approved.
      data-native-chat-dock-floor-lines={stacked ? undefined : roomy ? 5 : 2}
      className={cn(
        'min-h-0 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring',
        // Joined: the dock's frame scrolls, so the content never nests a scroller.
        joined
          ? 'shrink-0'
          : cn(
              'shrink overflow-auto scrollbar-sleek scrollbar-sleek-persistent',
              inSheet
                ? // The sheet's prompt slot is half the pane: what the title and answers leave of it.
                  roomy
                  ? 'max-h-[clamp(calc(var(--spacing)*30),calc(50cqh-var(--spacing)*50),calc(var(--spacing)*96))]'
                  : 'max-h-[clamp(calc(var(--spacing)*30),calc(50cqh-var(--spacing)*32),calc(var(--spacing)*72))]'
                : roomy
                  ? 'max-h-96'
                  : 'max-h-72'
            ),
        roomy ? 'space-y-3' : 'space-y-2',
        roomy ? 'has-[>p:first-child]:-mt-2.5' : 'has-[>p:first-child]:-mt-1',
        quiet ? 'text-chat-foreground-faint' : 'text-muted-foreground'
      )}
    >
      {countdown ? <p className="tabular-nums">{countdown}</p> : null}
      {approval.description && !repeatsApprovalChangeFile(approval.description, change) ? (
        <p className="whitespace-pre-wrap break-words">{approval.description}</p>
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
      {approval.decisionReason ? (
        <p className={cn('whitespace-pre-wrap break-words', roomy && 'text-xs')}>
          <span className={cn('font-medium', quiet ? 'text-chat-foreground' : 'text-foreground')}>
            {t('components.native-chat.approval.reason', 'Reason')}:{' '}
          </span>
          {approval.decisionReason}
        </p>
      ) : null}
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
  roomy,
  quietDetailRef,
  quietOtherArgumentsRef,
  scrollContainerRef
}: {
  approval: ChatApproval
  /** The page a sign-in request opens. */
  url: string | null
  quietDetail: ApprovalQuietDetail
  /** Draws the detail in its own block. */
  roomy: boolean
  quietDetailRef: ElementRef
  quietOtherArgumentsRef: ElementRef
  scrollContainerRef: ElementRef
}): React.JSX.Element | null {
  const t = useTranslate()
  return isPlanApprovalSubject(approval.subject) ? (
    <div data-native-chat-approval-plan="true" {...(roomy ? NATIVE_CHAT_QUOTE_SOURCE_PROPS : {})}>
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
  ) : quietDetail.change !== null && !quietDetail.open ? (
    <div className={cn(roomy && 'rounded-lg bg-foreground/5 px-3 py-2.5')}>
      <NativeChatApprovalChange change={quietDetail.change} />
    </div>
  ) : quietDetail.text !== null ? (
    <div className={cn('space-y-1', roomy && 'rounded-lg bg-foreground/5 px-3 py-2.5')}>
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
    </div>
  ) : approval.detail ? (
    <NativeChatApprovalDetail detail={approval.detail} scrollContainerRef={scrollContainerRef} />
  ) : null
}
