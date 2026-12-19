import { useState } from 'react'
import { toast } from 'sonner'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { remoteServerPairingFailureMessage } from '@/lib/remote-pairing/remote-server-pairing-error-copy'
import { useTranslate } from '@/i18n/use-translate'
import { FleetDialogFrame } from '../FleetDialogFrame'
import { copyText } from '../worker-join/worker-join-labels'
import type {
  WorkerChart,
  WorkerImage
} from '../../../../../shared/orchestration/worker-join/worker-join-contract'
import {
  COORDINATOR_INSTALL_DEFAULTS,
  coordinatorChartOf,
  coordinatorEndpoint,
  coordinatorInstallProblems,
  renderCoordinatorInstallCommand,
  renderCoordinatorUpgradeCommand,
  type CoordinatorInstallForm
} from '../../../../../shared/orchestration/coordinator-install/coordinator-install-command'
import { mintCoordinatorBootstrapLink } from '../../../../../shared/orchestration/coordinator-install/coordinator-bootstrap-mint'
import { CreateCoordinatorFields, type CoordinatorFormText } from './CreateCoordinatorFields'
import { saveK8sCoordinatorRecord } from './k8s-coordinator-records'
import {
  useCoordinatorBootstrapWait,
  type BootstrapWait,
  type BootstrapWaitFailure
} from './use-coordinator-bootstrap-wait'

function textOf(form: CoordinatorInstallForm): CoordinatorFormText {
  return { ...form, port: String(form.port) }
}

function formOf(text: CoordinatorFormText): CoordinatorInstallForm {
  return { ...text, port: Number(text.port.trim()), address: text.address.trim() }
}

/**
 * Create (or edit) a coordinator in Kubernetes: one copied `helm upgrade --install` carrying a
 * one-time pairing link, then a wait that pairs with the new coordinator as soon as it answers.
 * Edit copies `helm upgrade --reuse-values` with the changed form.
 */
export function CreateCoordinatorDialog({
  image,
  editing,
  onClose
}: {
  image: { workerImage: WorkerImage | null; workerChart: WorkerChart | null } | null
  editing?: { environmentId: string; form: CoordinatorInstallForm }
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const [typed, setTyped] = useState<CoordinatorFormText>(() =>
    textOf(
      editing?.form ?? {
        ...COORDINATOR_INSTALL_DEFAULTS,
        address: '',
        image: image?.workerImage?.image ?? ''
      }
    )
  )
  // The worker image may arrive after the dialog opened; a typed one overrides it.
  const [imageTyped, setImageTyped] = useState(editing !== undefined)
  const text = imageTyped ? typed : { ...typed, image: image?.workerImage?.image ?? typed.image }
  const form = formOf(text)
  const problems = coordinatorInstallProblems(form)
  const chart = coordinatorChartOf(image?.workerChart ?? null)
  const [command, setCommand] = useState<string | null>(null)
  const { wait, start } = useCoordinatorBootstrapWait((environmentId) =>
    saveK8sCoordinatorRecord(environmentId, form)
  )
  const blocked = problems.length > 0 || !chart
  const copied = command !== null

  const copy = async (): Promise<void> => {
    if (!chart || blocked) {
      return
    }
    if (editing) {
      const upgrade = renderCoordinatorUpgradeCommand(form, chart)
      if (await copyText(upgrade)) {
        saveK8sCoordinatorRecord(editing.environmentId, form)
        toast.success(
          t(
            'fleet.coordinatorInstall.upgradeCopied',
            'Upgrade command copied. Run it where kubectl reaches the cluster.'
          )
        )
        onClose()
      } else {
        toast.error(t('fleet.join.copyFailed', 'Could not reach the clipboard.'))
      }
      return
    }
    // One link per dialog: copying again copies the same command, so only one pairing exists.
    let install = command
    if (install === null) {
      const link = mintCoordinatorBootstrapLink({
        endpoint: coordinatorEndpoint(form),
        name: form.name
      })
      install = renderCoordinatorInstallCommand(form, chart, link)
      setCommand(install)
      start(link, form.name)
    }
    if (await copyText(install)) {
      toast.success(
        t(
          'fleet.coordinatorInstall.copied',
          'Install command copied. It holds a one-time pairing link: run it, don’t share it.'
        )
      )
    } else {
      toast.error(t('fleet.join.copyFailed', 'Could not reach the clipboard.'))
    }
  }

  const description = editing
    ? t(
        'fleet.coordinatorInstall.editDescription',
        'Copies a helm upgrade with these settings. Turning HA on is an upgrade too: the current volume seeds the replica store.'
      )
    : t(
        'fleet.coordinatorInstall.description',
        'Copies the install commands. The coordinator starts with a one-time pairing link kept in a Secret; this dialog pairs with it as soon as it answers.'
      )
  return (
    <FleetDialogFrame
      title={
        editing
          ? t('fleet.coordinatorInstall.editTitle', 'Edit coordinator {{name}}', {
              name: form.name
            })
          : t('fleet.coordinatorInstall.title', 'New coordinator in Kubernetes')
      }
      description={description}
      confirmLabel={
        wait.phase === 'paired'
          ? t('fleet.coordinatorInstall.done', 'Done')
          : editing
            ? t('fleet.coordinatorInstall.copyUpgrade', 'Copy upgrade command')
            : copied
              ? t('fleet.coordinatorInstall.copyAgain', 'Copy install command again')
              : t('fleet.coordinatorInstall.copyInstall', 'Copy install command')
      }
      busy={false}
      disabled={wait.phase === 'paired' ? false : blocked}
      onClose={onClose}
      onConfirm={() => (wait.phase === 'paired' ? onClose() : void copy())}
    >
      {copied ? null : (
        <CreateCoordinatorFields
          form={text}
          problems={problems}
          editing={editing !== undefined}
          haLocked={editing?.form.ha === true}
          imageKnown={image?.workerImage != null}
          onChange={(patch) => {
            if (patch.image !== undefined) {
              setImageTyped(true)
            }
            setTyped((prev) => ({ ...(imageTyped ? prev : text), ...patch }))
          }}
        />
      )}
      {chart ? null : (
        <p className="text-xs text-status-warning-text">
          {t(
            'fleet.coordinatorInstall.noChart',
            'This coordinator knows no worker chart, so the coordinator chart is unknown. Set one with `orca orchestration worker-chart-set`.'
          )}
        </p>
      )}
      {copied ? <WaitStatus wait={wait} name={form.name} /> : null}
    </FleetDialogFrame>
  )
}

function WaitStatus({
  wait,
  name
}: {
  wait: BootstrapWait
  name: string
}): React.JSX.Element | null {
  const t = useTranslate()
  const line =
    wait.phase === 'waiting'
      ? t('fleet.coordinatorInstall.waiting', 'Waiting for {{name}} to start…', { name })
      : wait.phase === 'pairing'
        ? t('fleet.coordinatorInstall.pairing', 'Pairing with {{name}}…', { name })
        : null
  if (wait.phase === 'paired') {
    return (
      <p className="text-sm">
        {t(
          'fleet.coordinatorInstall.paired',
          'Paired with {{name}}. It is in the host picker now.',
          { name: wait.name }
        )}
      </p>
    )
  }
  if (wait.phase === 'failed') {
    return (
      <p role="alert" className="text-sm text-destructive">
        {failureText(wait.failure, t)}
      </p>
    )
  }
  return line ? (
    <div className="grid gap-1 text-sm">
      <p className="flex items-center gap-2" aria-live="polite">
        <LoadingSpinner />
        {line}
      </p>
      <p className="text-xs text-muted-foreground">
        {t(
          'fleet.coordinatorInstall.runHint',
          'Run the copied commands where kubectl reaches your cluster. You can close this dialog; the command’s output says how to read the link for New › Pair a host.'
        )}
      </p>
    </div>
  ) : null
}

function failureText(failure: BootstrapWaitFailure, t: ReturnType<typeof useTranslate>): string {
  switch (failure.reason) {
    case 'unsupported':
      return t('fleet.coordinatorInstall.unsupported', 'This client cannot pair by install link.')
    case 'expired':
      return t(
        'fleet.coordinatorInstall.expired',
        'The install link expired before the coordinator answered. Copy a new install command.'
      )
    case 'proof-mismatch':
      return t(
        'fleet.coordinatorInstall.proofMismatch',
        'Something at that address answered without the install link’s secret. Nothing was paired; check the address.'
      )
    case 'not-a-bootstrap-link':
      return t('fleet.coordinatorInstall.notInstallLink', 'This is not an install link.')
    case 'pairing-refused':
      return remoteServerPairingFailureMessage(failure)
  }
}
