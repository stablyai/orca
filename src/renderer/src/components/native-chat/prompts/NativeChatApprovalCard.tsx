import { cn } from '@/lib/class-names'
import { useApprovalColors, USER_CARD } from './approval-card-color'
import { SecuritySurface } from '@/components/ui/security-surface'
import { useId, useRef } from 'react'
import { NativeChatApprovalContext, NativeChatApprovalRequest } from './NativeChatApprovalContext'
import { NativeChatApprovalHeader } from './NativeChatApprovalHeader'
import { NativeChatApprovalOption } from './NativeChatApprovalOption'
import { useReadBeforePress } from './use-read-before-press'
import { getNativeChatSendModifierLabel } from '@/lib/keyboard/native-chat-send-shortcut-label'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { nativeChatSendShortcut } from '#shared/native-chat/input/composer/native-chat-send-shortcut'
import { useTranslate } from '@/i18n/use-translate'
import { approvalBlockedPathToShow } from '#shared/agent-session/requests/prompts/agent-session-approval-blocked-path'
import {
  isNewerApprovalSubject,
  isPlanApprovalSubject,
  isUrlApprovalSubject,
  readApprovalUrl,
  URL_APPROVAL_OPEN_OPTION_ID
} from '#shared/agent-session/requests/prompts/agent-session-approval-subject'
import type { ChatApproval } from '#shared/native-chat/input/native-chat-interactive-prompt'
import {
  PROMPT_CARD_FOCUS_TARGET_SELECTOR,
  useNativeChatPromptCardFocus
} from '@/lib/text-input/focus/use-native-chat-prompt-card-focus'
import { useNativeChatApprovalQuietDetail } from './use-native-chat-approval-quiet-detail'
import { useApprovalCardFrameClasses } from './native-chat-approval-card-frame'
import { useNativeChatDockRefit } from '../pane/dock/use-native-chat-dock-fit'
import { openUrlRequestPage, urlOptionLabel } from './NativeChatUrlRequest'
import {
  NativeChatApprovalActions,
  type NativeChatApprovalOptionLook
} from './NativeChatApprovalActions'
import type { NativeChatApprovalDeclineWords } from './use-native-chat-approval-decline-words'

export type NativeChatApprovalCardProps = {
  approval: ChatApproval
  /** Names this prompt within its chat tab, so a released chat returns with its detail as the reader left it. */
  memoryKey?: string
  /** Deliver the option's transport-specific response token. */
  onChoose: (option: string) => void
  /** Cancel the active provider turn while this card owns the composer region. */
  onCancel?: () => void
  /** Without `onCancel`: fold the card to a strip and give the input back, writing nothing. */
  onCollapse?: () => void
  /** A choice is being delivered: the options wait for its answer. */
  isSubmitting?: boolean
  /** The option being sent, while `isSubmitting`: its button shows that it is working. */
  submittingOption?: string
  shouldFocus?: boolean
  /** Shown when the card has no options: only the terminal can answer it. */
  onOpenTerminal?: () => void
  /** A worker's prompt shown in its coordinator's chat: names the worker under the title. */
  worker?: { name: string; onOpen?: () => void }
  /** Live time left before the agent decides on its own, shown only when its screen shows it. */
  countdown?: string
  /** `stacked`: one of several cards above the composer, not the chat's own slot (no slot height, no focus).
   *  `dock`: stacked inside the worker dock, which draws the frame and scrolls. */
  placement?: 'composer' | 'stacked' | 'dock'
  /** Read off a terminal screen (folder trust, startup menus): keeps the full card. */
  parsedFromTerminal?: boolean
  wrapOptions?: boolean
  /** A reply field above the choices; its words go with the decline. */
  declineWords?: NativeChatApprovalDeclineWords
}

/** PTY options are literal replies; structured options are journal ids. The first option is primary unless the options are neutral. */
export function NativeChatApprovalCard({
  approval,
  memoryKey,
  onChoose,
  onCancel,
  onCollapse,
  isSubmitting = false,
  submittingOption,
  shouldFocus = false,
  onOpenTerminal,
  worker,
  countdown,
  placement = 'composer',
  parsedFromTerminal = false,
  wrapOptions = false,
  declineWords
}: NativeChatApprovalCardProps): React.JSX.Element {
  const colors = useApprovalColors()
  const t = useTranslate()
  const sendShortcut = useAppStoreKey('settings', nativeChatSendShortcut)
  const cardRef = useRef<HTMLDivElement>(null)
  const answersRef = useRef<HTMLDivElement>(null)
  const contentId = useId()
  const contentRef = useRef<HTMLDivElement>(null)
  const neededPath = approvalBlockedPathToShow(approval)
  // A newer Orca's subject: its detail is shown, and only the card's cancel answers.
  const newerSubject = isNewerApprovalSubject(approval.subject)
  // A page to open: its option opens it, and the back-out stays quiet.
  const url = isUrlApprovalSubject(approval.subject) ? approval.subject.url : null
  const title =
    url === null
      ? approval.title
      : t('components.native-chat.urlRequest.title', 'Sign-in requested')
  // With words typed in the reply field, the decline sends them and becomes the default answer.
  const withWords = declineWords?.value.trim() ? declineWords : undefined
  const stacked = placement !== 'composer'
  const joined = placement === 'dock'
  // Takes a reply in the chat's own slot, where it has room to space its parts out.
  const roomy = declineWords !== undefined && !stacked
  // A tool call's prompt reads as a quiet transcript row; plan reviews, sign-ins and prompts read
  // off a terminal screen keep the full card.
  const quiet = !parsedFromTerminal && url === null && !isPlanApprovalSubject(approval.subject)
  const {
    text: quietDetailText,
    change: quietDetailChange,
    otherArguments: quietOtherArguments,
    textRef: quietDetailRef,
    otherArgumentsRef: quietOtherArgumentsRef,
    open: quietDetailOpen,
    setOpen: setQuietDetailOpen,
    showsToggle: showsQuietDetailToggle
  } = useNativeChatApprovalQuietDetail(approval, quiet, memoryKey)
  const hasContext = Boolean(
    countdown ||
    approval.description ||
    approval.decisionReason ||
    neededPath ||
    approval.subject ||
    approval.detail
  )
  useNativeChatPromptCardFocus(cardRef, shouldFocus && !stacked)
  const wasRead = useReadBeforePress(answersRef)
  // The dock observes no box that grows with this capped content: a new countdown or detail asks it to re-fit.
  useNativeChatDockRefit(cardRef, !stacked, [
    countdown,
    approval.description,
    approval.decisionReason,
    neededPath,
    approval.subject,
    approval.detail
  ])
  const escape = onCancel ?? (isSubmitting ? undefined : onCollapse)
  const frame = useApprovalCardFrameClasses({ stacked, joined, quiet, roomy })

  const renderOption = (
    opt: ChatApproval['options'][number],
    i: number,
    look: NativeChatApprovalOptionLook
  ): React.JSX.Element => {
    const opensUrl = url !== null && opt.send === URL_APPROVAL_OPEN_OPTION_ID
    const sendsWords = withWords !== undefined && opt.send === withWords.optionId
    return (
      <NativeChatApprovalOption
        key={`${opt.label}-${i}`}
        label={sendsWords ? withWords.sendLabel : urlOptionLabel(t, url, opt)}
        primary={look.primary}
        ghost={look.ghost}
        enterHint={declineWords !== undefined && look.primary}
        enterModifier={sendsWords ? getNativeChatSendModifierLabel(sendShortcut) : undefined}
        describedBy={hasContext ? contentId : undefined}
        quiet={quiet || roomy}
        disabled={newerSubject || isSubmitting || (opensUrl && readApprovalUrl(url) === null)}
        sending={isSubmitting && opt.send === submittingOption}
        onClick={(event) => {
          if (!wasRead(event)) {
            return
          }
          if (sendsWords) {
            withWords.onSend()
            return
          }
          if (opensUrl) {
            openUrlRequestPage(url)
          }
          onChoose(opt.send)
        }}
      />
    )
  }

  return (
    <SecuritySurface>
      <div className={frame.outer}>
        <div className={frame.gutter}>
          <div className={frame.column}>
            <div
              ref={cardRef}
              data-native-chat-prompt-card-focus={(shouldFocus && !stacked) || undefined}
              data-native-chat-approval-card="true"
              role="group"
              aria-label={title}
              tabIndex={-1}
              onKeyDown={(event) => {
                // Held on the card past a draft, the first Tab reaches the default, not Cancel.
                const answer =
                  event.key === 'Tab' && !event.shiftKey && event.target === event.currentTarget
                    ? event.currentTarget.querySelector<HTMLElement>(
                        PROMPT_CARD_FOCUS_TARGET_SELECTOR
                      )
                    : null
                if (answer) {
                  event.preventDefault()
                  answer.focus()
                  return
                }
                if (event.key === 'Escape' && !event.nativeEvent.isComposing && escape) {
                  event.preventDefault()
                  event.stopPropagation()
                  if (!event.repeat && wasRead(event.nativeEvent)) {
                    escape()
                  }
                }
              }}
              // The chat's own approval keeps its title and choices visible as the dock fits a short pane.
              data-native-chat-dock-clip={stacked ? undefined : ''}
              className={cn(frame.card, colors && !worker && !newerSubject && USER_CARD)}
            >
              <NativeChatApprovalHeader
                title={title}
                worker={worker}
                quiet={quiet}
                joined={joined}
                stacked={stacked}
                isSubmitting={isSubmitting}
                onCancel={onCancel && ((event) => wasRead(event) && onCancel())}
                onCollapse={onCollapse}
              />
              {hasContext ? (
                <NativeChatApprovalContext
                  approval={approval}
                  change={quietDetailChange}
                  countdown={countdown}
                  neededPath={neededPath}
                  newerSubject={newerSubject}
                  quiet={quiet}
                  roomy={roomy}
                  joined={joined}
                  stacked={stacked}
                  contentId={contentId}
                  contentRef={contentRef}
                >
                  <NativeChatApprovalRequest
                    approval={approval}
                    url={url}
                    quietDetail={{
                      text: quietDetailText,
                      change: quietDetailChange,
                      otherArguments: quietOtherArguments,
                      open: quietDetailOpen
                    }}
                    roomy={roomy}
                    quietDetailRef={quietDetailRef}
                    quietOtherArgumentsRef={quietOtherArgumentsRef}
                    scrollContainerRef={contentRef}
                  />
                </NativeChatApprovalContext>
              ) : null}
              <NativeChatApprovalActions
                answersRef={answersRef}
                approval={approval}
                url={url}
                declineWords={declineWords}
                quiet={quiet}
                stacked={stacked}
                wrapOptions={wrapOptions}
                renderOption={renderOption}
                onOpenTerminal={onOpenTerminal}
                details={
                  showsQuietDetailToggle
                    ? { open: quietDetailOpen, setOpen: setQuietDetailOpen }
                    : null
                }
              />
            </div>
          </div>
        </div>
      </div>
    </SecuritySurface>
  )
}
