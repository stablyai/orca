import { Fragment, useEffect, useId, useRef, useState } from 'react'
import { ChevronRight } from 'lucide-react'
import { toast } from 'sonner'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { AgentIcon } from '@/components/agent/icons/AgentIcon'
import { cn } from '@/lib/class-names'
import { useAppStore } from '@/store/index'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { agentCliProductName } from '@/components/agent-cli-update/agent-cli-product-name'
import { openAgentCliUpdateFailure } from '@/components/agent-cli-update/agent-cli-update-failure-modal'
import { agentCliUpdateHostTarget } from '@/store/slices/runtime-host-updates/agent-cli-updates'
import { agentCliManualUpdate } from '../../../../../shared/agent-launch/installation/agent-cli-update'
import {
  agentCliUpdateBusy,
  agentCliUpdateHostRows,
  type AgentCliUpdateHost,
  type AgentCliUpdateHostRow
} from '../../../../../shared/agent-launch/installation/agent-cli-update-runs'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import { StatusBarListRow, type StatusBarListRowAction } from './StatusBarListRow'

const COPIED_RESET_MS = 2400

export type AgentCliUpdateRow = AgentCliUpdateHostRow & { hostKey: string }

export function agentCliUpdateRows(hostKey: string, host: AgentCliUpdateHost): AgentCliUpdateRow[] {
  return agentCliUpdateHostRows(host).map((row) => ({ hostKey, ...row }))
}

export type AgentCliUpdateGroup = {
  hostKey: string
  /** Null when every row is on this computer and no other host is added, so no host heading is needed. */
  label: string | null
  rows: readonly AgentCliUpdateRow[]
}

/** This computer's rows alone need no computer names. */
export function agentCliUpdateGroupsNamed(groups: readonly AgentCliUpdateGroup[]): boolean {
  return groups.some((group) => group.hostKey !== '' || (group.label && isPairedWebClientWindow()))
}

export function runAgentCliUpdateRow(row: AgentCliUpdateRow): void {
  void useAppStore.getState().runAgentCliUpdate(agentCliUpdateHostTarget(row.hostKey), row.agent)
}

export function copyAgentCliUpdateCommand(
  command: string,
  t: Translate,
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

function AgentCliUpdateListRow({
  row,
  hostLabel,
  onUpdate
}: {
  row: AgentCliUpdateRow
  hostLabel: string | null
  onUpdate: (row: AgentCliUpdateRow) => void
}): React.JSX.Element {
  const t = useTranslate()
  const drawerId = useId()
  const [expanded, setExpanded] = useState(false)
  const [copied, setCopied] = useState(false)
  const copyTimerRef = useRef<number | null>(null)

  useEffect(
    () => () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current)
      }
    },
    []
  )

  const { update, run } = row
  const manual = update ? agentCliManualUpdate(update) : null
  const product = agentCliProductName(row.agent, t, 'short')
  const target = hostLabel
    ? t('agentCliUpdate.cliOnHost', '{{cli}} on {{host}}', { cli: product, host: hostLabel })
    : product
  const fullVersion = update
    ? t('agentCliUpdate.versions', '{{installed}} → {{latest}}', {
        installed: update.installedVersion,
        latest: update.latestVersion
      })
    : null

  const onCopy = () => {
    if (!manual || !('command' in manual)) {
      return
    }
    void copyAgentCliUpdateCommand(manual.command, t, { announce: false }).then((ok) => {
      if (!ok) {
        return
      }
      setCopied(true)
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current)
      }
      copyTimerRef.current = window.setTimeout(() => {
        setCopied(false)
        copyTimerRef.current = null
      }, COPIED_RESET_MS)
    })
  }

  const disclosureLabel =
    manual && 'url' in manual
      ? expanded
        ? t('agentCliUpdate.hideInstructions', 'Hide instructions')
        : t('agentCliUpdate.showInstructions', 'Show instructions')
      : expanded
        ? t('agentCliUpdate.hideCommand', 'Hide command')
        : t('agentCliUpdate.showCommand', 'Show command')

  const message = manual && 'message' in manual ? manual.message : null
  const manualTarget = manual && !('message' in manual) && !run ? manual : null

  const action = ((): StatusBarListRowAction | null => {
    if (message || agentCliUpdateBusy(row)) {
      return null
    }
    if (!manualTarget) {
      return {
        label: run ? t('statusBar.attention.retry', 'Retry') : t('agentCliUpdate.update', 'Update'),
        onClick: () => onUpdate(row)
      }
    }
    return 'url' in manualTarget
      ? {
          label: t('agentCliUpdate.open', 'Open'),
          spokenLabel: t('agentCliUpdate.openInstructions', 'Open update instructions'),
          onClick: (event) => openAppHttpLink(manualTarget.url, { event })
        }
      : {
          label: copied
            ? t('agentCliUpdate.copied', 'Copied')
            : t('agentCliUpdate.copyCommand', 'Copy'),
          title: manualTarget.command,
          onClick: onCopy
        }
  })()

  return (
    <div className="col-span-full grid grid-cols-subgrid">
      <StatusBarListRow
        icon={<AgentIcon agent={row.agent} size={14} />}
        name={product}
        target={target}
        version={update?.latestVersion}
        versionTitle={fullVersion ?? undefined}
        status={
          run &&
          {
            queued: t('agentCliUpdate.queued', 'Queued'),
            running: t('agentCliUpdate.updating', 'Updating…'),
            failed: t('agentCliUpdate.failedStatus', 'Failed')
          }[run.phase]
        }
        failed={run?.phase === 'failed'}
        onShowFailure={
          run?.phase === 'failed'
            ? () =>
                openAgentCliUpdateFailure({
                  hostKey: row.hostKey,
                  agent: row.agent,
                  tryAgain: () => onUpdate(row)
                })
            : undefined
        }
        aside={
          manualTarget ? (
            <button
              type="button"
              aria-expanded={expanded}
              aria-controls={drawerId}
              aria-label={t('statusBar.attention.actionFor', '{{action}}, {{name}}', {
                action: disclosureLabel,
                name: target
              })}
              title={disclosureLabel}
              className="inline-flex size-[22px] shrink-0 cursor-pointer items-center justify-center rounded-[5px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none"
              onClick={() => setExpanded((prev) => !prev)}
            >
              <ChevronRight
                className={cn(
                  'size-3 transition-transform',
                  expanded && 'rotate-90 text-foreground'
                )}
              />
            </button>
          ) : null
        }
        action={action}
      />
      {message ? (
        <div className="col-span-2 col-start-2 pe-1.5 pb-2 text-xs leading-[1.4] whitespace-pre-wrap break-words text-muted-foreground">
          {message}
        </div>
      ) : null}
      {expanded && manualTarget ? (
        <div id={drawerId} className="col-span-2 col-start-2 pe-1.5 pb-2">
          <div className="mb-1 text-[10.5px] text-muted-foreground">
            {'url' in manualTarget
              ? t('agentCliUpdate.updateInstructions', 'Update instructions:')
              : fullVersion
                ? t('agentCliUpdate.runInTerminalWithVersion', 'Run in terminal ({{versions}})', {
                    versions: fullVersion
                  })
                : t('agentCliUpdate.runInTerminal', 'Run in terminal')}
          </div>
          <pre className="m-0 rounded-md bg-muted/60 px-2 py-1.5 font-mono text-2xs leading-[1.45] whitespace-pre-wrap break-all text-foreground">
            {'url' in manualTarget ? manualTarget.url : manualTarget.command}
          </pre>
        </div>
      ) : null}
    </div>
  )
}

/** Every computer's CLI rows; names the computers once more than this one is involved. */
export function AgentCliUpdateList({
  groups,
  onUpdate
}: {
  groups: readonly AgentCliUpdateGroup[]
  onUpdate: (row: AgentCliUpdateRow) => void
}): React.JSX.Element {
  const t = useTranslate()
  const named = agentCliUpdateGroupsNamed(groups)
  return (
    <>
      {groups.map((group) => {
        const heading = group.label ?? t('agentCliUpdate.thisComputer', 'This computer')
        const awaitingChoice = group.rows.filter(
          (row) => row.update?.automaticOnceChosen && !agentCliUpdateBusy(row)
        )
        return (
          <Fragment key={group.hostKey}>
            {named ? (
              <div
                title={heading}
                className="col-span-full truncate px-2 pt-1.5 text-2xs font-medium text-muted-foreground"
              >
                {heading}
              </div>
            ) : null}
            {group.rows.map((row) => (
              <AgentCliUpdateListRow
                key={`${group.hostKey}:${row.agent}`}
                row={row}
                hostLabel={group.label}
                onUpdate={onUpdate}
              />
            ))}
            {awaitingChoice.length > 0 ? (
              <p className="col-span-full px-2 pt-1 pb-2 text-xs text-muted-foreground">
                {t(
                  'agentCliUpdate.automaticOnceChosen',
                  'Select {{mode}} again in Settings to update automatically: {{clis}}',
                  {
                    mode: t('agentCliUpdate.auto', 'Auto-update'),
                    clis: awaitingChoice
                      .map((row) => agentCliProductName(row.agent, t, 'short'))
                      .join(', ')
                  }
                )}
              </p>
            ) : null}
          </Fragment>
        )
      })}
    </>
  )
}
