import { Copy } from 'lucide-react'
import { NativeChatForkIcon } from '@/components/native-chat/messages/actions/NativeChatForkIcon'
import { useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import {
  copyAgentSessionForkContext,
  startAgentSessionFork,
  type PreparedAgentSessionFork
} from './terminal-agent-session-fork'
import { useTranslate } from '@/i18n/use-translate'

type TerminalAgentSessionForkDialogProps = {
  open: boolean
  fork: PreparedAgentSessionFork | null
  onOpenChange: (open: boolean) => void
  onCancelAutoFocus: () => void
}

async function runForkDialogAction(
  action: () => Promise<boolean>,
  busyRef: { current: boolean },
  setBusy: (busy: boolean) => void,
  onOpenChange: (open: boolean) => void
): Promise<void> {
  busyRef.current = true
  setBusy(true)
  try {
    if (await action()) {
      onOpenChange(false)
    }
  } finally {
    busyRef.current = false
    setBusy(false)
  }
}

export function TerminalAgentSessionForkDialog({
  open,
  fork,
  onOpenChange,
  onCancelAutoFocus
}: TerminalAgentSessionForkDialogProps): React.JSX.Element {
  const t = useTranslate()
  const [busy, setBusy] = useState(false)
  const busyRef = useRef(false)
  // A started fork opens its own agent, which takes the keyboard.
  const cancelledRef = useRef(false)

  const handleCopyContext = async (): Promise<void> => {
    if (!fork || busyRef.current) {
      return
    }
    await runForkDialogAction(
      () => copyAgentSessionForkContext(fork),
      busyRef,
      setBusy,
      onOpenChange
    )
  }

  const handleStartFork = async (): Promise<void> => {
    if (!fork || busyRef.current) {
      return
    }
    await runForkDialogAction(() => startAgentSessionFork(fork), busyRef, setBusy, onOpenChange)
  }

  const handleOpenChange = (nextOpen: boolean): void => {
    if (busyRef.current && !nextOpen) {
      return
    }
    cancelledRef.current = !nextOpen
    onOpenChange(nextOpen)
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent
        className="sm:max-w-[520px]"
        onCloseAutoFocus={() => {
          if (cancelledRef.current) {
            onCancelAutoFocus()
          }
        }}
      >
        <DialogHeader>
          <DialogTitle className="text-base">
            {t(
              'auto.components.terminal.pane.TerminalAgentSessionForkDialog.64e292e8e3',
              'Fork Agent Session'
            )}
          </DialogTitle>
          <DialogDescription>
            {t(
              'auto.components.terminal.pane.TerminalAgentSessionForkDialog.619b5a35d2',
              'Create a top-level workspace fork and start a fresh agent tab with captured context.'
            )}
          </DialogDescription>
        </DialogHeader>

        <div className="flex items-start gap-3 rounded-md border border-border/60 bg-muted/20 px-3 py-3">
          <NativeChatForkIcon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
          <div className="min-w-0 space-y-1">
            <p className="text-sm font-medium">
              {t(
                'auto.components.terminal.pane.TerminalAgentSessionForkDialog.620461df22',
                'Top-level fork'
              )}
            </p>
            <p className="text-xs text-muted-foreground">
              {t(
                'auto.components.terminal.pane.TerminalAgentSessionForkDialog.0c8a8629b1',
                'The fork appears as its own workspace, not as a nested child. The new agent receives a bounded transcript as an editable draft.'
              )}
            </p>
          </div>
        </div>

        <DialogFooter>
          <Button variant="outline" disabled={busy} onClick={() => void handleCopyContext()}>
            <Copy className="size-4" />
            {t(
              'auto.components.terminal.pane.TerminalAgentSessionForkDialog.17fc841e59',
              'Copy context'
            )}
          </Button>
          <Button disabled={busy} onClick={() => void handleStartFork()}>
            <NativeChatForkIcon className="size-4" />
            {busy
              ? t(
                  'auto.components.terminal.pane.TerminalAgentSessionForkDialog.2b10412cfc',
                  'Creating...'
                )
              : t(
                  'auto.components.terminal.pane.TerminalAgentSessionForkDialog.9d25de2920',
                  'Create fork'
                )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
