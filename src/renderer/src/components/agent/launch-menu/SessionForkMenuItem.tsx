import { useContext, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { ChevronRight, GitFork } from 'lucide-react'
import { ConfirmationDialogContext } from '@/components/dismiss/confirmation/confirmation-dialog-context'
import {
  describeAiVaultCliForkFailure,
  launchAiVaultCliFork
} from '@/components/right-sidebar/ai-vault/session-actions/ai-vault-session-cli-fork'
import { notifyAiVaultSessionPreparationFailure } from '@/components/right-sidebar/ai-vault/session-actions/ai-vault-session-launch-feedback'
import { isKnownAiVaultResumeWorkspaceTarget } from '@/components/right-sidebar/ai-vault/session-actions/ai-vault-session-resume'
import {
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  useDropdownMenuClose
} from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import type { SessionForkSource } from '@/lib/agent-session/resume/cli-fork/session-fork-picker-rows'
import { useAppStore } from '@/store/index'
import { AI_VAULT_AGENTS } from '../../../../../shared/ai-vault/contracts/ai-vault-types'
import type { NewTabAgentMenuModel } from './new-tab-agent-menu-model'
import { SessionForkPicker } from './SessionForkPicker'

export function SessionForkMenuItem({
  worktreeId,
  groupId,
  agentMenu,
  onLaunch
}: {
  worktreeId: string
  groupId: string
  agentMenu: NewTabAgentMenuModel
  onLaunch: () => void
}): React.JSX.Element | null {
  const t = useTranslate()
  const confirm = useContext(ConfirmationDialogContext)
  const closeMenu = useDropdownMenuClose()
  const [available] = useState(() =>
    isKnownAiVaultResumeWorkspaceTarget(useAppStore.getState(), worktreeId)
  )
  const [open, setOpen] = useState(false)
  const row = useRef<HTMLDivElement>(null)
  const card = useRef<HTMLDivElement>(null)
  const search = useRef<HTMLInputElement>(null)
  if (!available) {
    return null
  }
  const settled = agentMenu.state === 'settled' ? agentMenu : null
  const caretInCard = () => card.current?.contains(document.activeElement) ?? false
  const fork = (source: SessionForkSource): void => {
    onLaunch()
    closeMenu()
    void launchAiVaultCliFork({
      source,
      worktreeId,
      confirm,
      targetGroupId: groupId,
      launchSource: 'tab_bar_quick_launch'
    }).catch((error: unknown) =>
      notifyAiVaultSessionPreparationFailure(
        error,
        source.session.agent,
        describeAiVaultCliForkFailure
      )
    )
  }
  return (
    <DropdownMenuSub open={open} onOpenChange={setOpen}>
      <DropdownMenuSubTrigger
        ref={row}
        hideChevron
        disabled={settled?.terminalPending}
        variant="launch-row"
        onClick={(event) => {
          event.preventDefault()
          flushSync(() => setOpen(true))
          search.current?.focus()
        }}
        onPointerMove={() => {
          // Radix focuses the row here; preventing the event would hide the pointer's direction too.
          if (caretInCard()) {
            queueMicrotask(() => search.current?.focus({ preventScroll: true }))
          }
        }}
      >
        <span className="flex min-h-9 min-w-0 flex-1 items-center gap-2 px-2 text-[13px]">
          <GitFork className="size-4" />
          {t('sessionFork.menuItem', 'Fork session into new terminal…')}
          <ChevronRight className="mr-[3px] ml-auto size-3.5 text-current" />
        </span>
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent
        ref={card}
        variant="picker"
        collisionPadding={8}
        className="flex max-h-(--radix-dropdown-menu-content-available-height) w-112 max-w-(--radix-dropdown-menu-content-available-width) flex-col"
        onFocus={(event) => {
          if (event.target === event.currentTarget) {
            search.current?.focus()
          }
        }}
        onFocusOutside={(event) => {
          // Off the rows Radix focuses the menu itself; only another row dismisses the card.
          if (event.target === row.current?.closest('[role="menu"]')) {
            event.preventDefault()
            search.current?.focus({ preventScroll: true })
          }
        }}
        onPointerEnter={() => {
          if (!caretInCard()) {
            search.current?.focus()
          }
        }}
        onEscapeKeyDown={(event) => {
          event.preventDefault()
          setOpen(false)
          row.current?.focus()
        }}
      >
        <SessionForkPicker
          worktreeId={worktreeId}
          // A failed check rules no agent out.
          detectedAgentIds={settled && (settled.detection.detectedIds ?? AI_VAULT_AGENTS)}
          inputRef={search}
          onFork={fork}
        />
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  )
}
