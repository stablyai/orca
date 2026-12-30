import { Fragment, useState, type ReactNode } from 'react'
import { Check, Copy } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import type { RemoteServerUpdateEntry } from '#shared/remote-runtime/host-updates/remote-server-update-entry'
import { useCopyFeedbackState } from '../right-sidebar/source-control/notes/copy-feedback'
import { MANUAL_UPDATE_STEPS_URL } from '../settings/runtime-environments/updates/RemoteServerManualUpdateLabel'
import { getRemoteServerManualUpdateHelp } from '../settings/runtime-environments/updates/RemoteServerUpdateStatus'
import { hostUpdateNeedsConfirming } from './StartPageHostUpdateButton'
import { openAppHttpLinkFromAnchor } from '@/lib/browser/navigation/app-http-link-open'
import { focusOpenStartPage } from '@/lib/workspace/creation/start-page-field-focus'
import type { StartPageHostUpdate } from '@/lib/workspace/creation/start-page-host-update'

const DOWNLOAD_LABEL = 'orca.dev/download'
const DOWNLOAD_URL = `https://${DOWNLOAD_LABEL}`

/** What to do on the host itself, a step each. */
function manualSteps(
  host: string,
  entry: RemoteServerUpdateEntry,
  url: string,
  t: Translate
): string[] {
  const { support, managedOverSsh } = entry
  // The rest of the reasons say themselves what stands in the way.
  if (!managedOverSsh && support?.reason === 'available') {
    return support.installMode === 'interactive'
      ? [
          t('startPage.hostUpdate.stepDownload', 'On {{host}}, open {{url}}', { host, url }),
          t('startPage.hostUpdate.stepInstall', 'Install Orca over the old version'),
          t('startPage.hostUpdate.stepOpen', 'Open Orca again')
        ]
      : [
          t(
            'auto.components.settings.RemoteServerUpdateStatus.nodeServerHelp',
            'Install the newer Orca release on the server, then restart orca serve.'
          )
        ]
  }
  return [getRemoteServerManualUpdateHelp(entry, t)]
}

function serverStepsLink(entry: RemoteServerUpdateEntry): string | null {
  return !entry.managedOverSsh &&
    (entry.isLinuxOrcad || entry.support?.installMode === 'supervised-headless-serve')
    ? MANUAL_UPDATE_STEPS_URL
    : null
}

function updatesAreOff(entry: RemoteServerUpdateEntry | null): boolean {
  const reason = entry?.support?.reason
  return reason === 'updates-disabled-by-policy' || reason === 'disabled-by-host-policy'
}

function lineText(
  { hostName: host, need, entry, running, checking }: StartPageHostUpdate,
  t: Translate
): string {
  if (running) {
    return entry?.phase === 'restarting'
      ? t('startPage.hostUpdate.hostRestarting', 'Restarting Orca on {{host}}', { host })
      : t('startPage.hostUpdate.hostUpdating', 'Updating Orca on {{host}}', { host })
  }
  if (checking) {
    return t('startPage.hostUpdate.checking', 'Checking {{host}} for an update…', { host })
  }
  if (entry?.managedCheckFailed) {
    return t('startPage.hostUpdate.checkFailed', "Couldn't check {{host}} for an update", { host })
  }
  if (entry?.phase === 'failed') {
    return t('startPage.hostUpdate.failed', "Couldn't update Orca on {{host}}", { host })
  }
  if (need === 'chat') {
    return t('startPage.hostUpdate.chat', 'Opens in a terminal on {{host}}', { host })
  }
  return t('startPage.hostUpdate.tooOld', 'Orca on {{host}} is too old', { host })
}

/** Beside the chips: what the picked machine's old Orca means for this start, and the way out. */
export function StartPageHostUpdateLine({
  update,
  waitingFor,
  onCancelSend,
  onManageHosts
}: {
  update: StartPageHostUpdate | null
  /** The host whose update the task waits for. */
  waitingFor: string | null
  onCancelSend: () => void
  onManageHosts: (() => void) | undefined
}): React.JSX.Element | null {
  const t = useTranslate()
  if (waitingFor !== null) {
    return (
      <Line
        action={
          <LineAction onClick={leavingLine(onCancelSend)}>
            {t('startPage.hostUpdate.dontSend', "Don't send")}
          </LineAction>
        }
      >
        {t('startPage.hostUpdate.sendsAfter', 'Stay here to send once {{host}} is back', {
          host: waitingFor
        })}
        {/* The button that shows this has no focus and is not read out. */}
        <span className="sr-only">
          {' '}
          {update?.running
            ? lineText(update, t)
            : t('startPage.hostUpdate.gettingReady', 'Getting ready')}
        </span>
      </Line>
    )
  }
  if (!update) {
    return null
  }
  const { hostName: host, need, entry, running, checking, onUpdate } = update
  const text = lineText(update, t)
  if (running || checking) {
    const progress = running && entry?.phase === 'downloading' ? entry.progress : null
    return (
      <Line>
        {text}
        {progress === null ? null : (
          // Out of the live region's reading, or every percent would be spoken.
          <span aria-hidden="true" className="tabular-nums">{` ${Math.round(progress)}%`}</span>
        )}
      </Line>
    )
  }
  if (entry?.phase === 'available') {
    if (hostUpdateNeedsConfirming(update)) {
      return (
        <Line
          action={
            <UpdatePanel
              update={update}
              entry={entry}
              label={t('startPage.hostUpdate.review', 'Update…')}
            />
          }
        >
          {text}
        </Line>
      )
    }
    return need === 'start' ? (
      <Line>
        {entry.liveLeafCount > 0
          ? t(
              'startPage.hostUpdate.firstDisconnects',
              'May disconnect {{count}} terminals on {{host}}',
              {
                host,
                count: entry.liveLeafCount,
                defaultValue_one: 'May disconnect {{count}} terminal on {{host}}'
              }
            )
          : t('startPage.hostUpdate.first', 'Updates Orca on {{host}} first', { host })}
      </Line>
    ) : (
      <Line
        action={
          <LineAction onClick={leavingLine(onUpdate)}>
            {need === 'chat'
              ? t('startPage.hostUpdate.updateForChat', 'Update for chat')
              : t('startPage.hostUpdate.update', 'Update')}
          </LineAction>
        }
      >
        {text}
      </Line>
    )
  }
  if (!entry) {
    // Not one of the servers updated from here, such as a WSL host; its own settings do that.
    return (
      <Line
        action={
          onManageHosts ? (
            <LineAction onClick={onManageHosts}>
              {t('auto.components.NewWorkspaceComposerCard.manageHosts', 'Manage hosts')}
            </LineAction>
          ) : null
        }
      >
        {text}
      </Line>
    )
  }
  const failed = entry.phase === 'failed' && !entry.managedCheckFailed
  return (
    <Line
      failed={failed}
      action={
        <UpdatePanel
          update={update}
          entry={entry}
          label={
            failed
              ? t('startPage.hostUpdate.byHand', 'Update by hand')
              : updatesAreOff(entry)
                ? t('startPage.hostUpdate.details', 'Details')
                : t('startPage.hostUpdate.showSteps', 'Show steps')
          }
        />
      }
    >
      {text}
    </Line>
  )
}

/** The press takes its own button away, so typing goes on in the task. */
const leavingLine = (run: () => void) => (): void => {
  focusOpenStartPage()
  run()
}

function Line({
  failed = false,
  action,
  children
}: {
  failed?: boolean
  action?: ReactNode
  children: ReactNode
}): React.JSX.Element {
  return (
    <div
      data-host-update-line=""
      className="flex min-h-6 min-w-0 items-center gap-2 px-1.5 text-xs text-muted-foreground"
    >
      <span
        role="status"
        className={
          failed ? 'min-w-0 wrap-anywhere text-agent-question-text' : 'min-w-0 wrap-anywhere'
        }
      >
        {children}
      </span>
      {action}
    </div>
  )
}

function LineAction({
  onClick,
  children
}: {
  onClick: () => void
  children: ReactNode
}): React.JSX.Element {
  return (
    <Button type="button" variant="link-quiet" size="inlineText" onClick={onClick}>
      {children}
    </Button>
  )
}

/** The warning before an update, or the steps where it has to be done on the host. */
function UpdatePanel({
  update,
  entry,
  label
}: {
  update: StartPageHostUpdate
  entry: RemoteServerUpdateEntry
  label: string
}): React.JSX.Element {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const { hostName: host, need, onUpdate } = update
  const confirms = hostUpdateNeedsConfirming(update)
  const failed = entry.phase === 'failed'
  const title = t('startPage.hostUpdate.title', 'Update Orca on {{host}}', { host })
  const versions = [entry.currentVersion, entry.targetVersion]
    .filter((version, index, all) => version && all.indexOf(version) === index)
    .join(' → ')
  // Where Send still works, its place does not offer the retry.
  const retries = failed && need !== 'start'
  const run = (): void => {
    setOpen(false)
    focusOpenStartPage()
    onUpdate()
  }
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button type="button" variant="link-quiet" size="inlineText">
          {label}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" sideOffset={8} tone="menu" aria-label={title}>
        {/* Over the menu surface's own inset, so the header's line runs edge to edge. */}
        <div className="-m-1.5 w-84 max-w-(--radix-popover-content-available-width) text-[13px] leading-5">
          <div className="flex min-h-9 items-center gap-3 border-b border-border py-1 pr-1.5 pl-3.5">
            <span className="min-w-0 flex-1 font-medium wrap-anywhere">{title}</span>
            {confirms || updatesAreOff(entry) ? (
              <span className="shrink-0 pr-2 text-xs text-muted-foreground tabular-nums">
                {versions}
              </span>
            ) : (
              <CopySteps
                heading={versions ? `${title} (${versions})` : title}
                entry={entry}
                host={host}
              />
            )}
          </div>
          {confirms ? (
            <p className="p-3.5 text-pretty">
              {entry.error ??
                t(
                  'startPage.hostUpdate.disconnects',
                  'Orca restarts there, which may disconnect {{count}} open terminals for a moment.',
                  {
                    count: entry.liveLeafCount,
                    defaultValue_one:
                      'Orca restarts there, which may disconnect {{count}} open terminal for a moment.'
                  }
                )}
            </p>
          ) : (
            <>
              {failed && entry.error ? (
                <p className="px-3.5 pt-3.5 text-xs text-pretty wrap-anywhere text-muted-foreground">
                  {entry.error}
                </p>
              ) : null}
              <Steps entry={entry} host={host} />
            </>
          )}
          {confirms || retries ? (
            <div className="flex justify-end px-3.5 pb-3.5">
              <Button type="button" size="xs" onClick={run}>
                {retries
                  ? t('startPage.hostUpdate.retry', 'Retry update')
                  : entry.updateAnyway
                    ? t('startPage.hostUpdate.updateAnyway', 'Update anyway')
                    : t('startPage.hostUpdate.update', 'Update')}
              </Button>
            </div>
          ) : null}
        </div>
      </PopoverContent>
    </Popover>
  )
}

/** On the menus' grid: the number where a row has its icon, the step where it has its name. */
function Steps({
  entry,
  host
}: {
  entry: RemoteServerUpdateEntry
  host: string
}): React.JSX.Element {
  const t = useTranslate()
  const steps = manualSteps(host, entry, DOWNLOAD_LABEL, t)
  const link = serverStepsLink(entry)
  return steps.length > 1 ? (
    <ol className="flex flex-col gap-2 p-3.5">
      {steps.map((step, index) => (
        <li key={step} className="flex gap-1.5">
          <span aria-hidden="true" className="w-4 shrink-0 text-muted-foreground tabular-nums">
            {index + 1}
          </span>
          <span className="min-w-0 wrap-anywhere">
            {step.split(DOWNLOAD_LABEL).map((text, part) => (
              <Fragment key={text}>
                {part > 0 ? <StepLink href={DOWNLOAD_URL}>{DOWNLOAD_LABEL}</StepLink> : null}
                {text}
              </Fragment>
            ))}
          </span>
        </li>
      ))}
    </ol>
  ) : (
    <p className="p-3.5 text-pretty wrap-anywhere">
      {steps[0]}
      {link ? (
        <>
          {' '}
          <StepLink href={link}>
            {t('settings.about.servers.howToUpdate', 'How to update')}
          </StepLink>
        </>
      ) : null}
    </p>
  )
}

function StepLink({ href, children }: { href: string; children: ReactNode }): React.JSX.Element {
  return (
    <Button asChild variant="link-underlined" size="inlineInherit">
      <a href={href} target="_blank" rel="noopener noreferrer" onClick={openAppHttpLinkFromAnchor}>
        {children}
      </a>
    </Button>
  )
}

function CopySteps({
  heading,
  entry,
  host
}: {
  heading: string
  entry: RemoteServerUpdateEntry
  host: string
}): React.JSX.Element {
  const t = useTranslate()
  const [copied, showCopied] = useCopyFeedbackState(false)
  const copy = async (): Promise<void> => {
    const steps = manualSteps(host, entry, DOWNLOAD_URL, t)
    const link = serverStepsLink(entry)
    try {
      await window.api.ui.writeClipboardText(
        [
          heading,
          ...(steps.length > 1 ? steps.map((step, index) => `${index + 1}. ${step}`) : steps),
          ...(link ? [link] : [])
        ].join('\n')
      )
      showCopied(true)
    } catch {
      toast.error(t('startPage.hostUpdate.copyFailed', "Couldn't copy the steps."))
    }
  }
  return (
    <Button type="button" variant="ghost-muted" size="xs" onClick={() => void copy()}>
      {copied ? <Check /> : <Copy />}
      <span aria-live="polite">
        {copied
          ? t('startPage.hostUpdate.copied', 'Copied')
          : t('startPage.hostUpdate.copySteps', 'Copy steps')}
      </span>
    </Button>
  )
}
