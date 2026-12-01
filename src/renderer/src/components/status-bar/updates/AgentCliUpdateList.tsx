import { useState } from 'react'
import { Copy, Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import { AgentIcon } from '@/components/agent/icons/AgentIcon'
import { Button } from '@/components/ui/button'
import { useAppStore } from '@/store/index'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { agentCliProductName } from '@/components/agent-cli-update/agent-cli-product-name'
import { openAgentCliUpdateFailure } from '@/components/agent-cli-update/agent-cli-update-failure-modal'
import {
  agentCliUpdateHostCheckable,
  agentCliUpdateHostOnline,
  agentCliUpdateHostTarget
} from '@/store/slices/runtime-host-updates/agent-cli-updates'
import {
  agentCliUpdateHostRows,
  agentCliUpdateStartable,
  type AgentCliUpdateHost,
  type AgentCliUpdateHostRow
} from '../../../../../shared/agent-launch/installation/agent-cli-update-runs'

export type AgentCliUpdateRow = AgentCliUpdateHostRow & { hostKey: string }

/** Every update offered or run on a host, including one started from a chat's notice. */
export function agentCliUpdateRows(hostKey: string, host: AgentCliUpdateHost): AgentCliUpdateRow[] {
  return agentCliUpdateHostRows(host).map((row) => ({ hostKey, ...row }))
}

export type AgentCliUpdateGroup = {
  hostKey: string
  /** Null when every row is on this computer and no other host is added, so no host heading is needed. */
  label: string | null
  rows: readonly AgentCliUpdateRow[]
}

export function runAgentCliUpdateRow(
  row: Pick<AgentCliUpdateRow, 'hostKey' | 'agent'>
): { update: NonNullable<AgentCliUpdateRow['update']>; attempt: number } | null {
  const state = useAppStore.getState()
  const host = state.agentCliUpdates.get(row.hostKey)
  const update = host?.updates.find(({ agent }) => agent === row.agent) ?? null
  const run = host?.runs[row.agent] ?? null
  if (
    !update ||
    !agentCliUpdateHostOnline(state, row.hostKey) ||
    !agentCliUpdateStartable({ agent: row.agent, update, run })
  ) {
    return null
  }
  void state.runAgentCliUpdate(agentCliUpdateHostTarget(row.hostKey), row.agent)
  const next = useAppStore.getState().agentCliUpdates.get(row.hostKey)?.runs[row.agent]
  return next &&
    next !== run &&
    next.attempt !== undefined &&
    (next.phase === 'queued' || next.phase === 'running')
    ? { update, attempt: next.attempt }
    : null
}

/** For a CLI Orca can't update itself: the user runs its command in a terminal. Resolves whether it copied. */
export function copyAgentCliUpdateCommand(
  command: string,
  t: Translate,
  // Off when the button itself shows that it copied.
  { announce = true }: { announce?: boolean } = {}
): Promise<boolean> {
  return window.api.ui.writeClipboardText(command).then(
    () => {
      if (announce) {
        toast.success(t('agentCliUpdate.commandCopied', 'Command copied'))
      }
      return true
    },
    () => {
      toast.error(t('agentCliUpdate.commandNotCopied', 'Could not copy the command'))
      return false
    }
  )
}

/** Read-only: asks the host again and starts nothing. Keeps its label while busy; the spinner shows it. */
function CheckButton({ hostKey, label }: { hostKey: string; label: string }): React.JSX.Element {
  const t = useTranslate()
  const [checking, setChecking] = useState(false)
  return (
    <Button
      type="button"
      variant="outline"
      size="xs"
      aria-label={label}
      data-attention-row-action=""
      disabled={checking}
      aria-busy={checking}
      onClick={() => {
        setChecking(true)
        void useAppStore
          .getState()
          .checkAgentCliUpdatesOnOpen(agentCliUpdateHostTarget(hostKey), true)
          .finally(() => setChecking(false))
      }}
    >
      {checking ? <Loader2 className="animate-spin motion-reduce:animate-none" /> : null}
      {t('agentCliUpdate.check', 'Check')}
    </Button>
  )
}

function AgentCliUpdateListRow({
  row,
  hostLabel,
  onUpdate
}: {
  row: AgentCliUpdateRow
  /** The computer heading this row sits under, when the list names computers. */
  hostLabel: string | null
  onUpdate: (row: AgentCliUpdateRow) => void
}): React.JSX.Element {
  const t = useTranslate()
  const { update, run } = row
  const online = useAppStore((s) => agentCliUpdateHostOnline(s, row.hostKey))
  // A refused or replaced peer gets no Check; an offline one under the same pairing keeps it.
  const checkable = useAppStore((s) => agentCliUpdateHostCheckable(s, row.hostKey))
  // A blocked updater may still be running, so its row offers no terminal command; an unconfirmed
  // one keeps its status beside the command, whose hint says it may still be running.
  const blocked = run?.phase === 'failed' && run.blocked === true
  const unconfirmed = run?.phase === 'failed' && run.unknown === true
  const manual = online && update && !update.runnable && !blocked ? update.command || null : null
  const product = agentCliProductName(row.agent, t, 'short')
  // Repeated Update, Try again and Copy buttons name the CLI and computer they act on, after the
  // visible label so speech and voice control match what is shown.
  const target = hostLabel
    ? t('agentCliUpdate.cliOnHost', '{{cli}} on {{host}}', { cli: product, host: hostLabel })
    : product
  const named = (label: string): string =>
    t('statusBar.attention.actionFor', '{{action}}, {{name}}', { action: label, name: target })
  const tryAgain = t('agentCliUpdate.tryAgain', 'Try again')
  const updateLabel = t('agentCliUpdate.update', 'Update')
  const copyLabel = t('agentCliUpdate.copyCommand', 'Copy')
  const failed = unconfirmed
    ? t('agentCliUpdate.notConfirmed', 'Not confirmed')
    : t('agentCliUpdate.failedStatus', 'Failed')
  const copyButton = manual ? (
    <Button
      type="button"
      variant="outline"
      size="xs"
      aria-label={named(copyLabel)}
      data-attention-row-action=""
      onClick={() => void copyAgentCliUpdateCommand(manual, t)}
    >
      <Copy />
      {copyLabel}
    </Button>
  ) : null
  return (
    <div>
      <div className="flex h-9 items-center gap-2 rounded-md ps-2 pe-1">
        <AgentIcon agent={row.agent} size={14} />
        <span className="truncate text-[13px]">{product}</span>
        <span className="ms-auto flex shrink-0 items-center gap-1.5">
          {run?.phase === 'queued' ? (
            <span className="text-2xs text-muted-foreground">
              {t('agentCliUpdate.queued', 'Queued')}
            </span>
          ) : run?.phase === 'running' ? (
            <>
              <span className="text-2xs text-muted-foreground">
                {t('agentCliUpdate.updating', 'Updating…')}
              </span>
              <Loader2 className="size-3 animate-spin text-muted-foreground motion-reduce:animate-none" />
            </>
          ) : run?.phase === 'failed' ? (
            <>
              {/* Plain status text like the popover's other rows; it still opens the error. */}
              <button
                type="button"
                aria-label={named(failed)}
                title={
                  unconfirmed
                    ? failed
                    : t('agentCliUpdate.failedChipTooltip', 'Update failed. Click to see details.')
                }
                className="cursor-pointer rounded text-2xs text-destructive hover:underline focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none"
                onClick={() =>
                  openAgentCliUpdateFailure({
                    hostKey: row.hostKey,
                    agent: row.agent,
                    tryAgain: () => onUpdate(row)
                  })
                }
              >
                {failed}
              </button>
              {online && agentCliUpdateStartable(row) ? (
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  aria-label={named(tryAgain)}
                  data-attention-row-action=""
                  onClick={() => onUpdate(row)}
                >
                  {tryAgain}
                </Button>
              ) : checkable && (run.unknown || run.blocked) ? (
                <CheckButton
                  hostKey={row.hostKey}
                  label={named(t('agentCliUpdate.check', 'Check'))}
                />
              ) : null}
              {copyButton}
            </>
          ) : (
            <>
              {update ? (
                // Versions always read left to right, so an RTL layout never shows an upgrade backwards.
                <span dir="ltr" className="text-2xs text-muted-foreground tabular-nums">
                  {t('agentCliUpdate.versions', '{{installed}} → {{latest}}', {
                    installed: update.installedVersion,
                    latest: update.latestVersion
                  })}
                </span>
              ) : null}
              {copyButton ??
                (update?.runnable ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    aria-label={named(updateLabel)}
                    data-attention-row-action=""
                    onClick={() => onUpdate(row)}
                  >
                    {updateLabel}
                  </Button>
                ) : null)}
            </>
          )}
        </span>
      </div>
      {manual ? (
        <p className="px-2 pb-1.5 text-2xs text-muted-foreground">
          {unconfirmed
            ? t(
                'agentCliUpdate.manualHintUnconfirmed',
                'If no update is still running, run in a terminal:'
              )
            : t('agentCliUpdate.manualHint', 'Run in a terminal:')}{' '}
          <code className="font-mono break-all text-foreground">{manual}</code>
        </p>
      ) : null}
    </div>
  )
}

/** The status bar popover's body: one row per CLI, grouped by host when more than one is listed. */
export function AgentCliUpdateList({
  groups,
  onUpdate,
  onUpdateAll
}: {
  groups: readonly AgentCliUpdateGroup[]
  onUpdate: (row: AgentCliUpdateRow) => void
  onUpdateAll: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const rows = groups.flatMap((group) => group.rows)
  const startable = rows.filter(agentCliUpdateStartable)
  return (
    <div className="flex flex-col p-1">
      {/* Same right inset as the rows, so Update all lines up with their buttons. */}
      <div className="flex min-h-7 items-center gap-2 ps-2 pe-1">
        <span className="text-2xs font-medium text-muted-foreground">
          {/* One word like the popover's other section headings; the count is on the pill. */}
          {t('agentCliUpdate.sectionHeading', 'CLIs')}
        </span>
        {startable.length > 1 ? (
          <Button
            type="button"
            variant="outline"
            size="xs"
            className="ms-auto"
            data-attention-row-action=""
            onClick={onUpdateAll}
          >
            {t('agentCliUpdate.updateAll', 'Update all')}
          </Button>
        ) : null}
      </div>
      {groups.map((group) => (
        <div key={group.hostKey}>
          {group.label ? (
            // Why truncate: a long unbroken computer name must not widen the popover.
            <div
              title={group.label}
              className="truncate px-2 pt-1.5 pb-1 text-2xs text-muted-foreground"
            >
              {group.label}
            </div>
          ) : null}
          {group.rows.map((row) => (
            <AgentCliUpdateListRow
              key={row.agent}
              row={row}
              hostLabel={group.label}
              onUpdate={onUpdate}
            />
          ))}
        </div>
      ))}
    </div>
  )
}
