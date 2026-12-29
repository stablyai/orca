import React from 'react'
import { toast } from 'sonner'
import { CircleAlert, Info } from 'lucide-react'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { Button } from '@/components/ui/button'
import { useAppStore } from '@/store'
import { revealTerminalPane } from '@/lib/workspace/activation/reveal-terminal-pane'
import { parsePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { activateAndRevealWorkspace } from '@/lib/workspace/activation/worktree-activation'
import { openExistingStructuredSession } from '@/lib/agent-session/open/open-existing-structured-session'
import {
  WSL_MOVE_UNREAD_CHATS_ID,
  type WslMoveBlocker,
  type WslMoveBlockingChat
} from '../../../../shared/wsl-move/wsl-move-driver-types'
import { wslMoveBlockerHint, wslMoveBlockerTitle } from './wsl-move-blocker-copy'
import type { WslMoveOrchestratorRecord } from '../../../../shared/wsl-move/wsl-move-orchestrator-types'
import {
  wslMoveOrchestratorLine,
  type WslMoveLineHost,
  type WslMoveOrchestratorLine
} from './wsl-move-orchestrator-copy'
import { WslMoveNotFoundLine } from './WslMoveNotFoundLine'
import {
  useWslMoveOrchestratorStatus,
  wslMoveOrchestratorRecordFor
} from './wsl-move-orchestrator-status'

/** Blockers that name terminal panes, which the user can go to and stop. */
export const PANE_BLOCKERS = new Set<WslMoveBlocker['kind']>([
  'agent-working',
  'process-running',
  'agent-not-resumable'
])

/** Opens the busy terminal so the user can stop it there; Orca never ends it for them. */
export function showBlockingTerminal(paneKey: string): void {
  const pane = parsePaneKey(paneKey)
  const { tabsByWorktree } = useAppStore.getState()
  const worktreeId = pane
    ? Object.entries(tabsByWorktree).find(([, tabs]) =>
        tabs.some((tab) => tab.id === pane.tabId)
      )?.[0]
    : undefined
  const shown =
    pane !== null &&
    worktreeId !== undefined &&
    revealTerminalPane({
      worktreeId,
      tabId: pane.tabId,
      leafId: pane.leafId,
      executionHostId: null
    })
  if (!shown) {
    toast(
      translate(
        'wslMove.orchestrator.terminalGone',
        "That terminal isn't open in this window any more. Check again to refresh."
      )
    )
  }
}

/** Opens the working chat, even with its tab closed, so the user can answer or stop it there. */
export function showBlockingChat({ sessionId, workspaceId }: WslMoveBlockingChat): void {
  activateAndRevealWorkspace(workspaceId, { executionHostId: LOCAL_EXECUTION_HOST_ID })
  const failed = (): void =>
    void toast(
      translate(
        'wslMove.orchestrator.chatNotOpened',
        'Orca could not open that chat. Check again to refresh.'
      )
    )
  void openExistingStructuredSession(
    { workspaceId, sessionId },
    {
      target: { kind: 'local' },
      present: (outcome) => {
        if (outcome !== 'activated') {
          failed()
        }
      },
      onError: failed
    }
  ).catch(() => undefined)
}

function startMove(distro: string, kind: WslMoveOrchestratorLine['kind'], clicks: number): void {
  if (kind !== 'distro-replaced') {
    void window.api.wslMove.orchestratorUserAction({ distro, action: 'retry' })
  } else if (clicks <= 1) {
    // A double click on Check again can end on this button, which has just replaced it.
    void window.api.wslMove.orchestratorUserAction({ distro, action: 'move-to-new-host' })
  }
}

function retryLabel(
  record: WslMoveOrchestratorRecord,
  kind: WslMoveOrchestratorLine['kind'],
  t: Translate
): string {
  if (record.state.kind === 'parked' && record.state.stateLost) {
    return t('wslMove.orchestrator.move', 'Move')
  }
  if (kind === 'distro-replaced') {
    return t('wslMove.orchestrator.moveToHost', 'Move to host')
  }
  return kind === 'declined'
    ? t('wslMove.orchestrator.moveAgain', 'Move again')
    : t('wslMove.orchestrator.checkAgain', 'Check again')
}

/** One line per distro on its host row: why its move waits, and what the user can do. */
export function WslMoveOrchestratorStatusLine({
  distro,
  environmentId,
  host,
  onRemoveHost
}: {
  distro: string
  /** The host row's environment: Add on host adds moved projects' folders there. */
  environmentId: string
  host: WslMoveLineHost
  /** The host row's own Remove, offered for a gone or replaced distro in place of the retired Restore. */
  onRemoveHost: () => void
}): React.JSX.Element | null {
  const t = useTranslate()
  const record = useWslMoveOrchestratorStatus((s) =>
    wslMoveOrchestratorRecordFor(s.records, distro)
  )
  const line = wslMoveOrchestratorLine(record, t, host)
  const left = record?.newDistroProjects?.projects
  const notFoundLine = left ? (
    <WslMoveNotFoundLine distro={distro} environmentId={environmentId} projects={left} />
  ) : null
  if (!line || !record) {
    return notFoundLine
  }
  const blockers =
    line.kind === 'deferred' && record.state.kind === 'deferred' ? record.state.blockers : []
  const paneKey = blockers.find((blocker) => !blocker.chats && PANE_BLOCKERS.has(blocker.kind))
    ?.ids[0]
  const chat = blockers
    .flatMap((blocker) => blocker.chats ?? [])
    .find(({ sessionId }) => sessionId !== WSL_MOVE_UNREAD_CHATS_ID)
  return (
    <>
      {notFoundLine}
      <div className="flex gap-2 text-xs" data-testid="wsl-move-orchestrator-status">
        {line.kind === 'deferred' || (line.kind === 'waiting' && !line.detail) ? (
          <Info className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
        ) : (
          <CircleAlert className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
        )}
        <div className="min-w-0 flex-1 space-y-1">
          <div className="text-muted-foreground">{line.text}</div>
          {line.kind === 'waiting' && line.detail ? (
            <div title={line.detail} className="line-clamp-3 wrap-anywhere text-muted-foreground">
              {line.detail}
            </div>
          ) : null}
          {blockers.map((blocker) => (
            <div
              key={`${blocker.kind}:${blocker.chats ? 'chats' : ''}`}
              className="text-muted-foreground"
            >
              {t('wslMove.orchestrator.blocker', '{{title}}. {{hint}}', {
                title: wslMoveBlockerTitle(blocker, t),
                hint: wslMoveBlockerHint(blocker, t)
              })}
            </div>
          ))}
          <div className="flex gap-1.5">
            {paneKey ? (
              <Button
                type="button"
                size="xs"
                variant="outline"
                onClick={() => showBlockingTerminal(paneKey)}
              >
                {t('wslMove.orchestrator.showTerminal', 'Show terminal')}
              </Button>
            ) : null}
            {chat ? (
              <Button
                type="button"
                size="xs"
                variant="outline"
                onClick={() => showBlockingChat(chat)}
              >
                {t('wslMove.orchestrator.showChat', 'Show chat')}
              </Button>
            ) : null}
            {line.kind === 'distro-gone' ? null : (
              <Button
                type="button"
                size="xs"
                variant="outline"
                onClick={(event) => startMove(record.distro, line.kind, event.detail)}
              >
                {retryLabel(record, line.kind, t)}
              </Button>
            )}
            {line.kind === 'distro-gone' || line.kind === 'distro-replaced' ? (
              // Secondary beside Move: a restored distro's host may be working fine.
              <Button
                type="button"
                size="xs"
                variant={line.kind === 'distro-gone' ? 'outline' : 'ghost'}
                onClick={onRemoveHost}
              >
                {t('wslMove.orchestrator.removeHost', 'Remove host…')}
              </Button>
            ) : null}
          </div>
        </div>
      </div>
    </>
  )
}
