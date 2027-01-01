import { lazy, Suspense, useSyncExternalStore, type ReactNode } from 'react'
import { Download } from 'lucide-react'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { Button } from '@/components/ui/button'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { Progress } from '@/components/ui/progress'
import {
  managedRuntimeInstallView,
  megabytes
} from '@/components/managed-runtime/managed-runtime-install-view'
import {
  readManagedRuntimeInstall,
  subscribeManagedRuntimeInstalls
} from '@/runtime/hosts/installation/managed-runtime-install-status'
import type { HostAccountSignInProvider } from '#shared/agent-accounts/host-account-sign-in-types'
import { formatFileSize } from '#shared/text/format-bytes'
import { programSubject, type MissingProgramRun } from './missing-program-sign-in'

const InstallerTerminal = lazy(() => import('./InstallerTerminal'))

/** What the sign-in box shows instead of its sentence and button while the program is missing. */
export type MissingProgramParts = {
  line: ReactNode
  /** Null keeps the sign-in's own button, which waits for its link. */
  button: ReactNode
  below: ReactNode
  spoken: string
}

const withoutStop = (text: string): string => text.replace(/[.。]$/u, '')

function DownloadLine({ agent, label }: { agent: HostAccountSignInProvider; label: string }) {
  const t = useTranslate()
  const read = () => readManagedRuntimeInstall(programSubject(agent))
  const snapshot = useSyncExternalStore(subscribeManagedRuntimeInstalls, read, read)
  const view = managedRuntimeInstallView(snapshot, label, false, t)
  const running = view.action?.kind === 'cancel'
  const operation = snapshot.kind === 'known' ? snapshot.state.operation : null
  const total = view.progress === null || !operation ? null : megabytes(operation.totalBytes ?? 0)
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 tabular-nums">
      <span className="flex min-w-0 items-center gap-1.5">
        {total === null && <LoadingSpinner className="size-3" />}
        <span className="grid min-w-0">
          <span className="col-start-1 row-start-1">
            {withoutStop(
              (running && view.status) ||
                t('components.managed-runtime.downloading', 'Downloading {{done}} MB.', {
                  done: megabytes(0)
                })
            )}
          </span>
          {total !== null && (
            // Holds the line's final width, so the bar stays put while the number grows.
            <span
              aria-hidden
              className="invisible col-start-1 row-start-1 hidden @min-[22rem]/sign-in:block"
            >
              {withoutStop(
                t(
                  'components.managed-runtime.downloadingOf',
                  'Downloading {{done}} MB of {{total}} MB.',
                  { done: total, total }
                )
              )}
            </span>
          )}
        </span>
      </span>
      {view.progress !== null && (
        <Progress
          value={view.progress}
          className="h-1 max-w-44 grow basis-16"
          aria-label={t('components.managed-runtime.progress', '{{agent}} download', {
            agent: label
          })}
        />
      )}
    </div>
  )
}

function ActionButton({ onClick, children }: { onClick?: () => void; children: ReactNode }) {
  // As wide as the sign-in's button, so nothing jumps from step to step.
  return (
    <Button size="sm" className="w-full min-w-43" disabled={!onClick} onClick={onClick}>
      {children}
    </Button>
  )
}

export function missingProgramParts(
  { step, proceed, installerEnded }: MissingProgramRun,
  agent: HostAccountSignInProvider,
  label: string,
  t: Translate
): MissingProgramParts {
  const tryAgain = (
    <ActionButton onClick={proceed}>
      {t('components.managed-runtime.tryAgain', 'Try again')}
    </ActionButton>
  )
  if (step.kind === 'download') {
    if (!step.failure) {
      return {
        line: <DownloadLine agent={agent} label={label} />,
        button: null,
        below: null,
        spoken: t('components.managed-runtime.progress', '{{agent}} download', { agent: label })
      }
    }
    const { cause } = step.failure
    const failed =
      cause?.code === 'disk' && cause.neededBytes
        ? t(
            'accounts.directory.downloadNeedsSpace',
            '{{agent}} needs {{size}} of free disk space',
            {
              agent: label,
              size: formatFileSize(cause.neededBytes, 'up')
            }
          )
        : t('accounts.directory.downloadFailed', "Couldn't download {{agent}}", { agent: label })
    const reason =
      cause?.code === 'network'
        ? t(
            'accounts.directory.downloadNetwork',
            'Check your network connection or proxy, then try again.'
          )
        : cause?.code === 'disk'
          ? t(
              'components.native-chat.writeNotice.freeDiskSpace',
              'Free up space on that disk, then try again.'
            )
          : undefined
    return {
      line: <span title={reason}>{failed}</span>,
      button: tryAgain,
      below: null,
      spoken: reason ? `${failed}. ${reason}` : failed
    }
  }
  const line =
    step.phase === 'offered'
      ? t('accounts.directory.installToContinue', 'Install {{agent}} CLI to continue', {
          agent: label
        })
      : step.phase === 'running'
        ? t('accounts.directory.installing', 'Installing {{agent}} CLI', { agent: label })
        : t('accounts.directory.installFailed', "Couldn't install {{agent}} CLI", { agent: label })
  return {
    line,
    spoken: line,
    button:
      step.phase === 'failed' ? (
        tryAgain
      ) : (
        <ActionButton onClick={step.phase === 'offered' ? proceed : undefined}>
          {step.phase === 'running' ? <LoadingSpinner /> : <Download />}
          {t('components.managed-runtime.installShort', 'Install')}
        </ActionButton>
      ),
    below:
      step.phase === 'offered' ? null : (
        <div className="-mt-0.5 mb-3">
          <Suspense fallback={null}>
            <InstallerTerminal
              key={step.attempt}
              agent={agent}
              label={label}
              attempt={step.attempt}
              running={step.phase === 'running'}
              onEnded={installerEnded}
            />
          </Suspense>
        </div>
      )
  }
}
