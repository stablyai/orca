import { Check } from 'lucide-react'
import { useId, useState } from 'react'
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { DialogCancel } from '@/components/ui/dialog-parts'
import { useReplacedDialogCancelRef } from '@/components/ui/use-replaced-dialog-cancel-ref'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Label } from '@/components/ui/label'
import { useTranslate } from '@/i18n/use-translate'
import type { CloseTerminalDialogCopyKind } from '@/store/slices/tabs/closing/running-terminal-close-confirm'
import { useModalReturnFocus } from '@/lib/pane-manager/pane-focus/useModalReturnFocus'

const NO_PENDING_TABS: readonly React.ReactElement[] = []

export default function CloseTerminalDialog({
  open,
  copyKind = 'command',
  subjectKey,
  workspaceName,
  agentName,
  codexExitHint,
  pendingTabs = NO_PENDING_TABS,
  targetInFront = true,
  onCancel,
  onConfirm
}: {
  open: boolean
  copyKind?: CloseTerminalDialogCopyKind
  /** Names the workspace in a terminal agent's title. */
  workspaceName?: string
  agentName?: string
  codexExitHint?: boolean
  pendingTabs?: readonly React.ReactElement[]
  /** The closing tab is the one the user is looking at, so the title alone identifies it. */
  targetInFront?: boolean
  /** Changing queued subject clears the previous tab’s opt-out without reopening the dialog. */
  subjectKey?: string
  onCancel: () => void
  onConfirm: (dontAskAgain: boolean) => void
}): React.JSX.Element {
  const checkboxId = useId()
  // Why: no Radix trigger, so dismiss would leave focus on body; Stop moves focus itself, and Cancel re-arms after a queued Stop.
  const { captureReturnFocus, skipReturnFocus, rearmReturnFocus } = useModalReturnFocus(open, {
    preferCapturedElement: true
  })
  const cancel = (): void => {
    rearmReturnFocus()
    onCancel()
  }
  // The front agent's prompt is title-only; other single targets must be named.
  const showList =
    pendingTabs.length > 1 ||
    (pendingTabs.length > 0 &&
      (!targetInFront || (copyKind === 'command' && Boolean(workspaceName))))
  const [dontAskAgain, setDontAskAgain] = useState(false)
  const [previousOpen, setPreviousOpen] = useState(open)
  const [previousSubjectKey, setPreviousSubjectKey] = useState(subjectKey)
  const [previousCount, setPreviousCount] = useState(pendingTabs.length)
  // A late process probe must not inherit consent to stop the previously listed tabs.
  if (pendingTabs.length !== previousCount) {
    setPreviousCount(pendingTabs.length)
    if (pendingTabs.length > previousCount) {
      setDontAskAgain(false)
    }
  }

  // Reset each new confirmation before paint to avoid flashing the previous opt-out.
  if (open !== previousOpen) {
    setPreviousOpen(open)
    if (open) {
      setDontAskAgain(false)
    }
  }

  // Queued subjects change without reopening; ignore closing-to-undefined so the checkbox cannot flash during exit.
  if (subjectKey !== previousSubjectKey) {
    setPreviousSubjectKey(subjectKey)
    if (subjectKey !== undefined) {
      setDontAskAgain(false)
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(isOpen) => {
        if (!isOpen) {
          cancel()
        }
      }}
    >
      <DialogContent
        size="confirm"
        initialFocus="cancel"
        scrollable
        aria-describedby={undefined}
        className={showList ? 'grid-rows-[auto_minmax(2rem,1fr)_auto]' : undefined}
        onOpenAutoFocus={captureReturnFocus}
      >
        <CloseTerminalDialogBody
          subjectKey={subjectKey}
          copyKind={copyKind}
          workspaceName={workspaceName}
          agentName={agentName}
          codexExitHint={codexExitHint}
          pendingTabs={pendingTabs}
          showList={showList}
          checkboxId={checkboxId}
          dontAskAgain={dontAskAgain}
          setDontAskAgain={setDontAskAgain}
          onCancel={cancel}
          onConfirm={(dontAskAgainChoice) => {
            skipReturnFocus()
            onConfirm(dontAskAgainChoice)
          }}
        />
      </DialogContent>
    </Dialog>
  )
}

// Keep translation and element construction behind the dialog portal's mount boundary.
function CloseTerminalDialogBody({
  subjectKey,
  copyKind,
  workspaceName,
  agentName,
  codexExitHint,
  pendingTabs = NO_PENDING_TABS,
  showList,
  checkboxId,
  dontAskAgain,
  setDontAskAgain,
  onCancel,
  onConfirm
}: {
  subjectKey?: string
  copyKind: CloseTerminalDialogCopyKind
  workspaceName?: string
  agentName?: string
  codexExitHint?: boolean
  pendingTabs?: readonly React.ReactElement[]
  showList: boolean
  checkboxId: string
  dontAskAgain: boolean
  setDontAskAgain: (value: boolean) => void
  onCancel: () => void
  onConfirm: (dontAskAgain: boolean) => void
}): React.JSX.Element {
  const t = useTranslate()
  const cancelRef = useReplacedDialogCancelRef(subjectKey)
  const queued = pendingTabs.length > 1
  const several = dontAskAgain && queued
  const isAgent = copyKind !== 'command'
  const title =
    copyKind === 'chat-agent'
      ? agentName
        ? t(
            'components.terminal.pane.CloseTerminalDialog.stopNamedChatAgentTitle',
            'Stop {{agent}} in this chat?',
            { agent: agentName }
          )
        : t(
            'components.terminal.pane.CloseTerminalDialog.stopChatAgentTitle',
            'Stop the agent in this chat?'
          )
      : copyKind === 'agent'
        ? workspaceName && agentName
          ? t(
              'components.terminal.pane.CloseTerminalDialog.stopNamedAgentInWorkspaceTitle',
              'Stop {{agent}} in “{{name}}”?',
              { agent: agentName, name: workspaceName }
            )
          : workspaceName
            ? t(
                'components.terminal.pane.CloseTerminalDialog.stopAgentInWorkspaceTitle',
                'Stop the agent in “{{name}}”?',
                { name: workspaceName }
              )
            : t(
                'auto.components.terminal.pane.CloseTerminalDialog.stop_agent_title',
                'Stop this agent?'
              )
        : t(
            'components.terminal.pane.CloseTerminalDialog.stopRunningCommandTitle',
            'Stop the running command?'
          )
  const action = isAgent
    ? t('components.terminal.pane.CloseTerminalDialog.stop', 'Stop')
    : t('components.terminal.pane.CloseTerminalDialog.stopAndClose', 'Stop and close')
  // Size both states together so opting out never moves the destructive action.
  const stableLabel = (one: string, all: string) =>
    queued ? (
      <span className="grid min-w-0">
        <span className="col-start-1 row-start-1 aria-hidden:invisible" aria-hidden={several}>
          {one}
        </span>
        <span className="col-start-1 row-start-1 aria-hidden:invisible" aria-hidden={!several}>
          {all}
        </span>
      </span>
    ) : (
      one
    )
  const optOut = (
    <div className="flex items-center gap-2">
      <Checkbox
        id={checkboxId}
        checked={dontAskAgain}
        onCheckedChange={(checked) => setDontAskAgain(checked === true)}
      />
      <Label htmlFor={checkboxId} variant="dialog-muted">
        {t('auto.components.confirmation.dialog.92bac3217e', "Don't ask again")}
      </Label>
    </div>
  )
  return (
    <>
      <DialogHeader>
        <DialogTitle className="[overflow-wrap:anywhere]">
          {stableLabel(title, t('terminal.close.queuedTitle', 'Stop work in these tabs?'))}
        </DialogTitle>
        {codexExitHint && !queued && copyKind === 'agent' && (
          <p className="text-sm text-muted-foreground">
            {t(
              'components.terminal.pane.CloseTerminalDialog.codexExitHint',
              'To let plugins save, cancel, type /exit in Codex, and wait for Codex to exit.'
            )}
          </p>
        )}
      </DialogHeader>
      {showList ? (
        <ul key={subjectKey} className="min-h-0 max-h-40 overflow-y-auto scrollbar-sleek">
          {pendingTabs.map((target, index) => (
            <li
              key={target.key}
              className="flex items-start gap-2"
              aria-current={index === 0 && !several ? 'true' : undefined}
            >
              {queued && (
                <span className="mt-2 size-3 shrink-0">
                  {index === 0 || several ? <Check aria-hidden className="size-3" /> : null}
                </span>
              )}
              <div className="min-w-0 flex-1">{target}</div>
            </li>
          ))}
        </ul>
      ) : null}
      <DialogFooter start={optOut}>
        <DialogCancel
          ref={cancelRef}
          variant="ghost"
          onClick={(event) => {
            event.preventDefault()
            onCancel()
          }}
        >
          {t('auto.components.terminal.pane.CloseTerminalDialog.1d1a7a9c1f', 'Cancel')}
        </DialogCancel>
        <Button
          type="button"
          variant="destructive"
          size="sm"
          onClick={() => onConfirm(dontAskAgain)}
        >
          {stableLabel(
            action,
            t('terminal.close.stopAll', 'Stop all {{total}} tabs', {
              total: pendingTabs.length
            })
          )}
        </Button>
      </DialogFooter>
    </>
  )
}
