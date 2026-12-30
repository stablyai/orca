import { useId } from 'react'
import { Loader2 } from 'lucide-react'
import type { UpdateStatus } from '#shared/updater/update-status-types'
import { UPDATER_FAILURE_COPY } from '#shared/updater/updater-failure-copy'
import { isWindowsUserAgent } from '@/app-shell/platform/user-agent-platform'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '../../ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '../../ui/tooltip'
import { ReleaseNotesLink, UpdateOfferCardContent } from './UpdateOfferCardContent'
import { updateOfferTitle } from './update-card-visibility'

export function UpdateReadyContent({
  status,
  releaseUrl,
  localCliBusy,
  onRestart,
  onClose
}: {
  status: Extract<UpdateStatus, { state: 'downloaded' }>
  releaseUrl?: string
  localCliBusy: boolean
  onRestart: () => void
  onClose?: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const cliBusyId = useId()
  const { version, installing } = status
  // aria-disabled, not disabled: the pressed button keeps keyboard focus.
  const blocked = installing || localCliBusy
  const action = (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          size="sm"
          aria-disabled={blocked}
          className="aria-disabled:cursor-default"
          aria-describedby={localCliBusy ? cliBusyId : undefined}
          onClick={blocked ? undefined : onRestart}
        >
          {installing ? (
            <Loader2 className="size-3.5 animate-spin motion-reduce:animate-none" />
          ) : null}
          {installing
            ? t('auto.components.UpdateCard.restarting', 'Restarting...')
            : t('auto.components.UpdateCard.68b235d264', 'Restart to Update')}
        </Button>
      </TooltipTrigger>
      {blocked ? null : (
        <TooltipContent side="top" sideOffset={6} collisionPadding={8}>
          {/* Chats are kept through an update only where the terminal host keeps their agents. */}
          {isWindowsUserAgent()
            ? t(
                'auto.components.UpdateCard.b1d867f4fb',
                "Your terminal sessions won't be interrupted during the update."
              )
            : t(
                'auto.components.UpdateCard.2d6c3703a9',
                "Your terminal sessions and most chats won't be interrupted during the update."
              )}
        </TooltipContent>
      )}
    </Tooltip>
  )
  const required = status.requiredByOrca
    ? t('updates.emergencyRequired.summary', 'Orca {{version}} is required. Restart to update.', {
        version
      })
    : status.requiredByTeam
      ? t(
          'updates.teamRequired.summary',
          'Your team requires Orca {{version}}. Restart to update.',
          { version }
        )
      : null
  const held =
    status.automaticInstallHeld && !installing
      ? t(
          'updates.failure.automaticInstallTerminalBusy',
          UPDATER_FAILURE_COPY.automaticInstallTerminalBusy
        )
      : null
  const notes = [required, held].filter((note) => note !== null)
  return (
    <UpdateOfferCardContent
      title={updateOfferTitle(true, t)}
      version={version}
      link={releaseUrl ? <ReleaseNotesLink url={releaseUrl} /> : null}
      action={action}
      onClose={onClose}
    >
      {notes.length > 0 || localCliBusy ? (
        <>
          {notes.map((note) => (
            <p key={note} className="text-xs leading-[18px] text-muted-foreground">
              {note}
            </p>
          ))}
          {localCliBusy ? (
            <p
              id={cliBusyId}
              className="rounded-md bg-status-warning-background px-2.5 py-1.5 text-xs text-status-warning-text"
            >
              {t('updates.ready.cliBusy', 'Waiting for local agent CLI update to finish')}
            </p>
          ) : null}
        </>
      ) : null}
    </UpdateOfferCardContent>
  )
}
