import { useState, type ReactNode } from 'react'
import { Check, Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import type { KeepChangesAction, KeepChangesStatus } from '#shared/updater/keep-changes-update'
import { releaseOfSourceBuild } from '#shared/updater/source-build'
import { getReleaseNotesUrlForVersion } from '#shared/updater/release-channel'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { NoticeCloseButton } from '@/components/ui/notice-close-button'
import { useTranslate } from '@/i18n/use-translate'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import { cn } from '@/lib/class-names'
import { useNow } from '@/lib/window-activity/use-now'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  KEEP_CHANGES_STEPS,
  keepChangesProblemText,
  keepChangesStepLabel
} from './keep-changes-copy'
import { launchConflictAgent, launchFailedBuildAgent } from './launch-update-agent'

type Phase<P extends KeepChangesStatus['phase']> = Extract<KeepChangesStatus, { phase: P }>
type Act = (action: KeepChangesAction) => void

function Body({ children }: { children: ReactNode }): React.JSX.Element {
  return <p className="mt-2 text-xs leading-relaxed text-(--notice-description)">{children}</p>
}

function Lines({ items, code }: { items: readonly string[]; code?: boolean }): React.JSX.Element {
  return (
    <ul
      className={cn(
        'scrollbar-sleek mt-2.5 max-h-28 space-y-1 overflow-y-auto rounded-md bg-(--notice-secondary) px-2.5 py-2 text-xs break-words',
        code && 'font-mono'
      )}
    >
      {items.map((item, index) => (
        <li key={`${index}:${item}`}>{item}</li>
      ))}
    </ul>
  )
}

function Actions({ children }: { children: ReactNode }): React.JSX.Element {
  return <div className="mt-3 flex flex-wrap gap-2">{children}</div>
}

/** Every unfinished phase says so, because "did I lose anything?" is the first question. */
function NothingChanged(): React.JSX.Element {
  const t = useTranslate()
  return (
    <Body>
      {t(
        'updates.keepChanges.nothingChanged',
        'The Orca you are using and your source folder have not changed.'
      )}
    </Body>
  )
}

function Working({ status, act }: { status: Phase<'working'>; act: Act }): React.JSX.Element {
  const t = useTranslate()
  const minutes = Math.max(0, Math.floor((useNow(60_000) - status.startedAt) / 60_000))
  const current = KEEP_CHANGES_STEPS.indexOf(status.step)
  return (
    <>
      <Body>
        {t(
          'updates.keepChanges.workingBody',
          'This can take 5 to 20 minutes. Keep using Orca; it asks before switching.'
        )}
      </Body>
      <ol className="mt-3 space-y-1.5 text-xs">
        {KEEP_CHANGES_STEPS.map((step, index) => (
          <li
            key={step}
            aria-current={index === current ? 'step' : undefined}
            className={cn(
              'flex items-center gap-2',
              index !== current && 'text-(--notice-description)'
            )}
          >
            <span className="grid size-3.5 shrink-0 place-items-center">
              {index < current ? (
                <Check className="size-3.5" aria-hidden="true" />
              ) : index === current ? (
                <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <span className="size-1 rounded-full bg-current opacity-60" />
              )}
            </span>
            {keepChangesStepLabel(step, t)}
          </li>
        ))}
      </ol>
      <div className="mt-3 flex items-center justify-between gap-2">
        <span className="text-xs text-(--notice-description) tabular-nums">
          {t('updates.keepChanges.elapsed', '{{minutes}} min so far', { minutes })}
        </span>
        <Button size="sm" variant="secondary" onClick={() => act({ type: 'cancel' })}>
          {t('updates.keepChanges.stop', 'Stop update')}
        </Button>
      </div>
    </>
  )
}

function Conflict({ status, act }: { status: Phase<'conflict'>; act: Act }): React.JSX.Element {
  const t = useTranslate()
  const [asked, setAsked] = useState(false)
  const [asking, setAsking] = useState(false)
  const askAgent = (): void => {
    setAsking(true)
    void launchConflictAgent(status)
      .then(setAsked)
      .finally(() => setAsking(false))
  }
  return (
    <>
      <Body>
        {asked
          ? t(
              'updates.keepChanges.agentWorking',
              'An agent is working on it in the floating workspace and asks you if it needs a choice. The update goes on by itself afterwards.'
            )
          : t(
              'updates.keepChanges.conflictBody',
              'The new version and your change “{{change}}” edit the same lines.',
              { change: status.change }
            )}
      </Body>
      <Lines items={status.files} code />
      {status.unresolved ? (
        <p role="alert" className="mt-2 text-xs text-destructive">
          {t('updates.keepChanges.unresolved', 'These files still have conflicts.')}
        </p>
      ) : null}
      <NothingChanged />
      <Actions>
        <Button size="sm" disabled={asking} onClick={askAgent}>
          {asked
            ? t('updates.keepChanges.askAnother', 'Ask another agent')
            : t('updates.keepChanges.askAgent', 'Ask an agent to resolve')}
        </Button>
        <Button size="sm" variant="secondary" onClick={() => act({ type: 'continue' })}>
          {t('updates.keepChanges.continue', 'Continue')}
        </Button>
        <Button size="sm" variant="ghost" onClick={() => act({ type: 'show-folder' })}>
          {t('updates.keepChanges.openFolder', 'Open folder')}
        </Button>
        <Button size="sm" variant="ghost" onClick={() => act({ type: 'cancel' })}>
          {t('updates.keepChanges.stop', 'Stop update')}
        </Button>
      </Actions>
    </>
  )
}

function StoppedActions({
  status,
  act
}: {
  status: Phase<'stopped'>
  act: Act
}): React.JSX.Element {
  const t = useTranslate()
  const { problem, version, source, logPath, switching } = status
  if (switching) {
    const closesTerminals = problem === 'open-terminals'
    const retry = async (): Promise<void> => {
      if (closesTerminals) {
        await window.api.pty.management.killAll()
      }
      act({ type: switching })
    }
    return (
      <Actions>
        <Button size="sm" onClick={() => void retry().catch(console.error)}>
          {closesTerminals
            ? t('updates.keepChanges.closeTerminals', 'Close terminals and switch')
            : t('updates.keepChanges.tryAgain', 'Try again')}
        </Button>
        <Button size="sm" variant="secondary" onClick={() => act({ type: 'finish' })}>
          {t('updates.keepChanges.stay', 'Stay on this version')}
        </Button>
      </Actions>
    )
  }
  if (problem === 'no-changes') {
    return (
      <Actions>
        <Button
          size="sm"
          onClick={(event) => openAppHttpLink(getReleaseNotesUrlForVersion(version), { event })}
        >
          {t('updates.selfBuilt.official', 'Download the official version')}
        </Button>
      </Actions>
    )
  }
  if (problem === 'newer-than-release') {
    const close = (): void => {
      act({ type: 'cancel' })
      appStoreActions.dismissUpdate(version)
    }
    return (
      <Actions>
        <Button size="sm" onClick={close}>
          {t('updates.keepChanges.stay', 'Stay on this version')}
        </Button>
      </Actions>
    )
  }
  return (
    <Actions>
      {problem === 'source-missing' ? (
        <Button size="sm" onClick={() => act({ type: 'choose-source' })}>
          {t('updates.keepChanges.chooseFolder', 'Choose folder')}
        </Button>
      ) : null}
      {problem === 'build-failed' && source ? (
        <Button
          size="sm"
          onClick={() =>
            void launchFailedBuildAgent({ version, source, ...(logPath ? { logPath } : {}) })
          }
        >
          {t('updates.keepChanges.askAgentToFix', 'Ask an agent to fix it')}
        </Button>
      ) : null}
      <Button
        size="sm"
        variant={
          problem === 'source-missing' || (problem === 'build-failed' && source)
            ? 'secondary'
            : 'default'
        }
        onClick={() => act({ type: 'continue' })}
      >
        {problem === 'interrupted'
          ? t('updates.keepChanges.continue', 'Continue')
          : problem === 'outdated'
            ? t('updates.keepChanges.redo', 'Update again')
            : t('updates.keepChanges.tryAgain', 'Try again')}
      </Button>
      {problem === 'uncommitted-changes' ? (
        <Button
          size="sm"
          variant="secondary"
          onClick={() => act({ type: 'continue', withoutUncommitted: true })}
        >
          {t('updates.keepChanges.withoutUncommitted', 'Continue without them')}
        </Button>
      ) : null}
      {logPath ? (
        <Button size="sm" variant="ghost" onClick={() => act({ type: 'show-log' })}>
          {t('updates.keepChanges.showLog', 'Show log')}
        </Button>
      ) : null}
      <Button size="sm" variant="ghost" onClick={() => act({ type: 'cancel' })}>
        {t('updates.keepChanges.discard', 'Discard update')}
      </Button>
    </Actions>
  )
}

function Stopped({ status, act }: { status: Phase<'stopped'>; act: Act }): React.JSX.Element {
  const t = useTranslate()
  const { problem, details = [] } = status
  return (
    <>
      <Body>{keepChangesProblemText(problem, details, t)}</Body>
      {details.length > 0 && problem !== 'newer-than-release' ? (
        <Lines items={details} code={problem !== 'outdated' && problem !== 'merge-commits'} />
      ) : null}
      {status.switching ? null : <NothingChanged />}
      <StoppedActions status={status} act={act} />
    </>
  )
}

function Ready({ status, act }: { status: Phase<'ready'>; act: Act }): React.JSX.Element {
  const t = useTranslate()
  return (
    <>
      <Body>
        {t(
          'updates.keepChanges.readyBody',
          'It has these changes of yours. Switching restarts Orca, and you can go back to the version you have now.'
        )}
      </Body>
      {status.changes.length > 0 ? <Lines items={status.changes} /> : null}
      {status.alreadyOfficial.length > 0 ? (
        <>
          <Body>
            {t(
              'updates.keepChanges.alreadyOfficial',
              'The official version already has these, so they were not added again:'
            )}
          </Body>
          <Lines items={status.alreadyOfficial} />
        </>
      ) : null}
      <Actions>
        <Button size="sm" onClick={() => act({ type: 'switch' })}>
          {t('updates.keepChanges.switch', 'Switch and restart')}
        </Button>
        <Button size="sm" variant="secondary" onClick={() => appStoreActions.hideKeepChangesCard()}>
          {t('updates.keepChanges.later', 'Later')}
        </Button>
      </Actions>
    </>
  )
}

function Switched({ status, act }: { status: Phase<'switched'>; act: Act }): React.JSX.Element {
  const t = useTranslate()
  return (
    <>
      <Body>
        {status.wentBack
          ? t(
              'updates.keepChanges.wentBackBody',
              'The other version is still on this Mac. You can switch to it in Settings › Updates.'
            )
          : t(
              'updates.keepChanges.switchedBody',
              'Your changes are in it. If something is wrong, go back now or later in Settings › Updates.'
            )}
      </Body>
      <Actions>
        <Button size="sm" onClick={() => act({ type: 'finish' })}>
          {t('updates.keepChanges.done', 'Done')}
        </Button>
        {status.wentBack ? null : (
          <Button size="sm" variant="secondary" onClick={() => act({ type: 'go-back' })}>
            {t('updates.keepChanges.goBack', 'Go back')}
          </Button>
        )}
      </Actions>
    </>
  )
}

/** Follows "Update and keep my changes" from the first step to the switched app. */
export function KeepChangesUpdateCard(): React.JSX.Element | null {
  const t = useTranslate()
  const status = useAppStoreKey('keepChangesUpdate', (snapshot) => snapshot?.status ?? null)
  const hidden = useAppStoreKey('keepChangesCardHidden')
  if (!status || status.phase === 'idle' || hidden) {
    return null
  }
  const act: Act = (action) => {
    void window.api.updater.keepChanges.act(action).catch((error: unknown) => {
      // A refused switch already shows its reason on the card.
      if (action.type !== 'switch' && action.type !== 'go-back') {
        toast.error(t('updates.keepChanges.actionFailed', 'That didn’t work'), {
          description: readIpcErrorDetail(error)
        })
      }
    })
  }
  const close = (): void => {
    if (status.phase === 'switched') {
      act({ type: 'finish' })
    } else {
      appStoreActions.hideKeepChangesCard()
    }
  }
  const version = releaseOfSourceBuild(status.version)
  const title = {
    working: t('updates.keepChanges.workingTitle', 'Preparing Orca {{version}}', { version }),
    conflict: t('updates.keepChanges.conflictTitle', 'One of your changes needs a decision'),
    stopped:
      status.phase === 'stopped' && status.problem === 'outdated'
        ? t(
            'updates.keepChanges.outdatedTitle',
            'Orca {{version}} is missing your latest changes',
            {
              version
            }
          )
        : status.phase === 'stopped' && status.problem === 'newer-than-release'
          ? t('updates.keepChanges.newerTitle', 'Your Orca is newer than {{version}}', { version })
          : status.phase === 'stopped' && status.switching
            ? t('updates.keepChanges.notSwitchedTitle', 'Orca did not switch to {{version}}', {
                version
              })
            : t('updates.keepChanges.stoppedTitle', 'The update to {{version}} stopped', {
                version
              }),
    ready: t('updates.keepChanges.readyTitle', 'Orca {{version}} is ready. Switch now?', {
      version
    }),
    switching: t('updates.keepChanges.switchingTitle', 'Switching to Orca {{version}}…', {
      version
    }),
    switched: t('updates.keepChanges.switchedTitle', 'You are now on Orca {{version}}', { version })
  }[status.phase]
  return (
    <Card
      size="notice"
      role="complementary"
      aria-label={title}
      aria-live="polite"
      className="relative"
    >
      {status.phase === 'switching' ? null : (
        <NoticeCloseButton label={t('updates.keepChanges.hide', 'Hide')} onClick={close} />
      )}
      <div className="p-4">
        <h3 className="text-sm font-semibold">{title}</h3>
        {status.phase === 'working' ? (
          <Working status={status} act={act} />
        ) : status.phase === 'conflict' ? (
          <Conflict key={status.change} status={status} act={act} />
        ) : status.phase === 'stopped' ? (
          <Stopped status={status} act={act} />
        ) : status.phase === 'ready' ? (
          <Ready status={status} act={act} />
        ) : status.phase === 'switched' ? (
          <Switched status={status} act={act} />
        ) : (
          <Body>{t('updates.keepChanges.switchingBody', 'Orca closes and opens again.')}</Body>
        )}
      </div>
    </Card>
  )
}
