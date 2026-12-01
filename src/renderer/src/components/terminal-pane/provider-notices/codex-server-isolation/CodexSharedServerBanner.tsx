import {
  getTerminalNoticeLifetime,
  isTerminalNoticeLifetimeCurrent,
  type TerminalNoticeLifetime
} from '../terminal-notice-lifetime'
import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store/index'
import { useLivePaneForegroundAgent } from '@/store/keyed-subscriptions/use-keyed-store-hooks'
import { isCodexSharedServerWarningEnabled } from '../../../../../../shared/agent-launch/startup/codex-terminal-server-isolation'
import type { CodexSharedServerStatus } from '../../../../../../shared/agent-launch/startup/codex-shared-server-command'
import { makePaneKey } from '../../../../../../shared/workspace-layout/stable-pane-id'
import { useModalReturnFocus } from '@/lib/pane-manager/pane-focus/useModalReturnFocus'
import { OldTerminalDialog } from '../terminal-upgrade/OldTerminalDialog'
import { CodexSharedServerFixDialog } from './CodexSharedServerFixDialog'
import { openTerminalBesideTab } from '../../context-menu/open-terminal-beside-tab'
import {
  PaneBannerLearnMore,
  PaneTopWarningBanner
} from '../../appearance/pane-top-banner/PaneTopWarningBanner'
import { retireCodexTerminalServerIsolationNotice } from './codex-terminal-server-isolation-notice'

// Why a ladder: Codex joins or starts the server a few seconds after its process appears.
const CHECK_DELAYS_MS = [1_000, 4_000, 10_000] as const

/** Asks on the ladder until an answer is yes; returns a cancel that drops any later answer. */
function askUntilOnSharedServer(
  ask: (ptyId: string) => Promise<CodexSharedServerStatus>,
  ptyId: string,
  onJoined: (status: CodexSharedServerStatus) => void
): () => void {
  let cancelled = false
  let timer: ReturnType<typeof setTimeout> | undefined
  const schedule = (attempt: number): void => {
    timer = setTimeout(() => {
      void ask(ptyId)
        .catch((): CodexSharedServerStatus => ({ joined: false }))
        .then((status) => {
          if (cancelled) {
            return
          }
          if (status.joined) {
            onJoined(status)
          } else if (attempt + 1 < CHECK_DELAYS_MS.length) {
            schedule(attempt + 1)
          }
        })
    }, CHECK_DELAYS_MS[attempt])
  }
  schedule(0)
  return () => {
    cancelled = true
    clearTimeout(timer)
  }
}

function usePaneCodexSharedServerStatus(
  ptyId: string,
  enabled: boolean,
  recheck: number,
  lifetime: TerminalNoticeLifetime | undefined
): CodexSharedServerStatus | null {
  const [answer, setAnswer] = useState<{
    lifetime: TerminalNoticeLifetime
    status: CodexSharedServerStatus
  }>()
  useEffect(() => {
    if (!enabled || !lifetime) {
      return
    }
    const cancel = askUntilOnSharedServer(window.api.pty.isCodexOnSharedServer, ptyId, (status) => {
      if (isTerminalNoticeLifetimeCurrent(lifetime)) {
        setAnswer({ lifetime, status })
      }
    })
    return () => {
      cancel()
      setAnswer(undefined)
    }
  }, [enabled, ptyId, recheck, lifetime])
  return answer?.lifetime === lifetime ? (answer?.status ?? null) : null
}

export function CodexSharedServerBanner({
  ptyId,
  tabId,
  leafId
}: {
  ptyId: string
  tabId: string
  leafId: string
}): React.JSX.Element | null {
  const t = useTranslate()
  const paneKey = makePaneKey(tabId, leafId)
  const lifetime = getTerminalNoticeLifetime(ptyId)
  const [dismissedLifetime, setDismissedLifetime] = useState<TerminalNoticeLifetime>()
  const dismissed =
    lifetime !== undefined &&
    (dismissedLifetime === lifetime || lifetime.dismissed.has('codex-shared-server'))
  const warningEnabled = useAppStore(
    (state) => state.settings !== null && isCodexSharedServerWarningEnabled(state.settings)
  )
  // Why either signal: a typed codex is seen by the process read, or by its hooks when that read has no command marks.
  const baselineForeground = useAppStore((state) => state.paneForegroundAgentByPaneKey[paneKey])
  const liveForeground = useLivePaneForegroundAgent(paneKey, baselineForeground)
  const hookCodexInPane = useAppStore(
    (state) => state.agentStatusByPaneKey.get(paneKey)?.agentType === 'codex'
  )
  const codexInPane = liveForeground?.agent === 'codex' || hookCodexInPane
  // Why a recheck: after the fix stops the server, the banner hides unless a new one is joined.
  const [recheck, setRecheck] = useState(0)
  const status = usePaneCodexSharedServerStatus(
    ptyId,
    warningEnabled && codexInPane && !dismissed,
    recheck,
    lifetime
  )
  const [openDialog, setOpenDialog] = useState<'fix' | 'oldTerminal' | null>(null)
  // Why: neither dialog has a Radix trigger, so closing it would leave focus on document.body.
  const { captureReturnFocus, skipReturnFocus } = useModalReturnFocus(openDialog !== null)
  const showDialog = (dialog: 'fix' | 'oldTerminal'): void => {
    captureReturnFocus()
    setOpenDialog(dialog)
  }
  // Keep open dialogs mounted after Codex ends so they close normally and return focus.
  if (!status && openDialog === null) {
    return null
  }
  const { body, primaryAction } =
    status?.joined && status.openedBeforeWrapper
      ? {
          body: (
            <>
              {t(
                'terminal.codexSharedServerBanner.openedBeforeUpdateBody',
                'This terminal was opened before Orca started giving each Codex its own server.'
              )}{' '}
              <PaneBannerLearnMore onClick={() => showDialog('oldTerminal')} />
            </>
          ),
          primaryAction: (
            <Button
              type="button"
              variant="outline"
              size="xs"
              onClick={() => openTerminalBesideTab(tabId)}
            >
              {t('terminal.paneTopBanner.openNewTerminal', 'Open new terminal')}
            </Button>
          )
        }
      : {
          body: (
            <>
              {t(
                'terminal.codexSharedServerBanner.body',
                'Sessions may end unexpectedly, and agent status may be wrong.'
              )}{' '}
              <PaneBannerLearnMore onClick={() => showDialog('fix')} />
            </>
          ),
          primaryAction: (
            <Button type="button" variant="outline" size="xs" onClick={() => showDialog('fix')}>
              {t('terminal.codexSharedServerBanner.fix', 'Fix')}
            </Button>
          )
        }
  const closeDialog = (open: boolean): void => {
    if (!open) {
      setOpenDialog(null)
    }
  }
  return (
    <>
      {status ? (
        <PaneTopWarningBanner
          title={t(
            'terminal.codexSharedServerBanner.title',
            'This Codex is sharing a server with your other Codex tabs'
          )}
          body={body}
          primaryAction={primaryAction}
          onDismiss={() => {
            if (lifetime && isTerminalNoticeLifetimeCurrent(lifetime)) {
              lifetime.dismissed.add('codex-shared-server')
            }
            setDismissedLifetime(lifetime)
          }}
          onDontShowAgain={() =>
            void useAppStore.getState().updateSettings({ codexSharedServerWarning: false })
          }
          onShown={retireCodexTerminalServerIsolationNotice}
        />
      ) : null}
      <OldTerminalDialog
        open={openDialog === 'oldTerminal'}
        title={t(
          'terminal.codexSharedServerBanner.oldTerminalDialogTitle',
          'Why this Codex shares a server'
        )}
        description={t(
          'terminal.codexSharedServerBanner.oldTerminalDialogRisk',
          'Codex sessions that share a server can end together, and agent status can be wrong.'
        )}
        cause={t(
          'terminal.codexSharedServerBanner.oldTerminalDialogCause',
          'Older terminals still share a Codex server. Open a new terminal to run Codex on a separate server.'
        )}
        onOpenChange={closeDialog}
        onOpenNewTerminal={() => {
          // Why: a new terminal takes focus; only when none opens does focus return to this pane.
          if (openTerminalBesideTab(tabId)) {
            skipReturnFocus()
          }
          setOpenDialog(null)
        }}
      />
      <CodexSharedServerFixDialog
        ptyId={ptyId}
        open={openDialog === 'fix'}
        onOpenChange={closeDialog}
        onServerStopped={() => setRecheck((count) => count + 1)}
      />
    </>
  )
}
