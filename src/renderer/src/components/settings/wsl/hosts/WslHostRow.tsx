import { FolderInput, TerminalSquare, Trash2 } from 'lucide-react'
import {
  ORCAD_HOST_NEWER_DEFERRAL_CODE,
  ORCAD_DISTRO_ID_UNPROVEN_DEFERRAL_CODE,
  isWslHostRestartDeferral,
  type WslHostConnectIntent,
  type WslHostPastLiveTerminals,
  type WslHostStatus
} from '../../../../../../shared/remote-runtime/wsl-hosts/wsl-host-types'
import type { PublicKnownRuntimeEnvironment } from '../../../../../../shared/remote-runtime/host-catalog/runtime-environments'
import type { OrcadWslDeploymentLink } from '../../../../../../shared/remote-runtime/host-catalog/wsl-host-deployment-link'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { useRuntimeHostStatusSelector } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { LoadingSpinner } from '../../../ui/LoadingSpinner'
import {
  getWslHostNotConnectedLabel,
  getWslHostRowDetail,
  getWslHostStatusLabel,
  isUnansweredRuntimeHostEntry,
  wslHostStatusForDisplay
} from '@/runtime/hosts/wsl/wsl-host-row-status'
import { wslHostStatusDetailMessage } from '@/runtime/hosts/wsl/wsl-host-failure-text'
import { Button } from '../../../ui/button'
import { DropdownMenuItem } from '../../../ui/dropdown-menu'
import { ConfirmStrip } from '../../runtime-environments/managed-servers/managed-server-row-content'
import {
  isOrcadUncountedTerminalsDeferral,
  isOrcadUpdateChatsDeferral,
  ORCAD_UPDATE_LEGACY_CHATS_CODE
} from '../../../../../../shared/remote-runtime/orcad-lifecycle/orcad-managed-runtime'
import { ServerListRow, ServerRowChip, type ServerRowStatus } from '../../host-rows/ServerListRow'
import { WslMoveOrchestratorStatusLine } from '../../../wsl-move/move-status/WslMoveOrchestratorStatusLine'
import { hasOpenWslMoveNewDistroProjects } from '../../../wsl-move/move-status/WslMoveNotFoundLine'
import {
  wslMoveOrchestratorLine,
  type WslMoveLineHost
} from '../../../wsl-move/move-status/wsl-move-orchestrator-copy'
import {
  useWslMoveOrchestratorStatus,
  wslMoveOrchestratorRecordFor
} from '../../../wsl-move/move-status/wsl-move-orchestrator-status'
import { wslFailureWithoutCommand } from '../../../wsl-move/move-status/wsl-failure-reason'
import {
  openWslMoveDialogFor,
  useWslMoveMovableCount
} from '../../../wsl-move/start-move/wsl-move-entry'
import { WslMoveHostRowOffer } from '../../../wsl-move/start-move/WslMoveHostRowOffer'
import { WslHostConnectOnLaunchSwitch } from './WslHostConnectOnLaunchSwitch'
import {
  wslHostDeferredUpdateAction,
  wslHostDeferredUpdateLine,
  wslHostUpdateAnywayMessage,
  wslHostUpdateAnywayRequest
} from './wsl-host-deferred-update-action'
import { WslHostDeferredUpdateButton } from './WslHostDeferredUpdateButton'
import { WslHostSetAsideButton } from '../../../wsl-host-set-aside/WslHostSetAsideButton'
import {
  hasLeftoverServerFiles,
  openWslHostSetAsideDialog
} from '@/runtime/hosts/wsl/wsl-host-set-aside'
import { WslHostOrcaAccountNotice } from './WslHostOrcaAccountNotice'

function getWslHostRowStatus(
  status: WslHostStatus | undefined,
  unavailable: boolean,
  t: Translate = translate
): ServerRowStatus | null {
  if (unavailable) {
    return null
  }
  const label = getWslHostStatusLabel(status, t)
  switch (status?.state) {
    case 'ready':
      return {
        label: t('auto.components.settings.RuntimeEnvironmentsPane.serverConnected', 'Connected'),
        tone: 'success'
      }
    case 'connecting':
    case 'reconnecting':
      return label ? { label, tone: 'muted', busy: true } : null
    case 'failed':
      return label ? { label, tone: 'destructive' } : null
    case 'unverifiable':
      return label ? { label, tone: 'warning' } : null
    case 'distro-stopped':
    case 'idle':
      return label ? { label, tone: 'muted' } : null
    case 'closed':
    case undefined:
      // #54432: nothing connected it yet this run; muted, never an error. Remove explains itself.
      return status?.removalPending
        ? null
        : { label: getWslHostNotConnectedLabel(t), tone: 'muted' }
  }
}

export type WslHostRowProps = {
  environment: PublicKnownRuntimeEnvironment & { orcadDeployment: OrcadWslDeploymentLink }
  status: WslHostStatus | undefined
  unavailableLabel: string | null
  acceptsNewWork: boolean
  connectingId: string | null
  confirmingForceId: string | null
  setConfirmingForceId: (confirmationId: string | null) => void
  connect: (
    environmentId: string,
    intent?: WslHostConnectIntent,
    pastLiveTerminals?: WslHostPastLiveTerminals
  ) => Promise<void>
  onRestart: (environment: PublicKnownRuntimeEnvironment) => void
  onRemove: (environment: PublicKnownRuntimeEnvironment) => void
  connectOnLaunch: boolean
  /** Null while the switch can't be saved (an older main). */
  onConnectOnLaunchChange: ((enabled: boolean) => void) | null
}

/** One WSL host in Settings → Orca servers. */
export function WslHostRow({
  environment,
  status,
  unavailableLabel,
  acceptsNewWork,
  connectingId,
  confirmingForceId,
  setConfirmingForceId,
  connect,
  onRestart,
  onRemove,
  connectOnLaunch,
  onConnectOnLaunchChange
}: WslHostRowProps): React.JSX.Element {
  const t = useTranslate()
  const desktopSignedIn = useAppStoreKey(
    'orcaProfileAuthStatus',
    (orcaProfileAuthStatus) => orcaProfileAuthStatus?.state === 'connected'
  )
  const moveRecords = useWslMoveOrchestratorStatus((s) => s.records)
  const ready = status?.state === 'ready'
  const shown = wslHostStatusForDisplay(
    status,
    useRuntimeHostStatusSelector(environment.id, isUnansweredRuntimeHostEntry)
  )
  const deferred = unavailableLabel ? null : status?.deferredUpdate
  // A restart, not an update, lets this server take moved projects; until then the row offers no move.
  const offersRestart = isWslHostRestartDeferral(deferred?.code)
  const offersMove = !unavailableLabel && acceptsNewWork && !offersRestart
  const updateAction = wslHostDeferredUpdateAction(deferred)
  // A refreshed status must not swap in a different risk while confirmation is open.
  const confirmationId =
    deferred?.forceable &&
    deferred.incumbentVersion !== undefined &&
    (updateAction === 'confirm-legacy-chats' || isOrcadUncountedTerminalsDeferral(deferred.code))
      ? JSON.stringify([
          environment.id,
          deferred.incumbentVersion,
          deferred.candidateVersion,
          deferred.code,
          deferred.incumbentStopped
        ])
      : null
  const confirmingUpdate = confirmationId !== null && confirmingForceId === confirmationId
  const connectDisabled =
    unavailableLabel !== null || connectingId !== null || status?.state === 'connecting'
  const distro = environment.orcadDeployment.distro
  const leftoverServerFiles = !unavailableLabel && hasLeftoverServerFiles(status)
  const showsSteps =
    leftoverServerFiles || (status?.detailCode?.startsWith('unrecordedServer') ?? false)
  const moveRecord = wslMoveOrchestratorRecordFor(moveRecords, distro)
  const hasMovableProjects = useWslMoveMovableCount(distro) > 0
  const rawDetail = shown?.detail ? wslHostStatusDetailMessage(shown) : null
  // Its set-aside steps need the whole text.
  const detail = leftoverServerFiles || !rawDetail ? rawDetail : wslFailureWithoutCommand(rawDetail)
  const moveHost: WslMoveLineHost = {
    connection: ready
      ? 'connected'
      : status?.state === 'connecting' || status?.state === 'reconnecting'
        ? 'connecting'
        : 'off',
    connectOnLaunch,
    // Its steps stay in the row's own line.
    failure: showsSteps ? null : (detail ?? undefined),
    hasMovableProjects
  }
  const moveStatus = unavailableLabel ? null : wslMoveOrchestratorLine(moveRecord, t, moveHost)
  const moveSaysWhy =
    !ready && !showsSteps && moveStatus?.kind === 'waiting' && moveStatus.detail !== undefined
  // A done record still shows the projects a replaced distro's host could not re-take.
  const moveLine =
    !unavailableLabel && (moveStatus !== null || hasOpenWslMoveNewDistroProjects(moveRecord))
  const extraFooter =
    deferred && confirmingUpdate ? (
      <ConfirmStrip
        message={wslHostUpdateAnywayMessage(deferred, t)}
        tone={updateAction === 'confirm-legacy-chats' ? 'default' : 'destructive'}
        confirmLabel={t(
          'auto.components.settings.managedServers.row.updateAnyway',
          'Update anyway'
        )}
        keepLabel={t('auto.components.settings.managedServers.row.notNow', 'Not now')}
        disabled={connectingId !== null}
        onConfirm={() => {
          setConfirmingForceId(null)
          // Update's admission, pinned to the build this deferral was decided over.
          const { intent, pastLiveTerminals } = wslHostUpdateAnywayRequest(deferred)
          void connect(environment.id, intent, pastLiveTerminals)
        }}
        onKeep={() => setConfirmingForceId(null)}
      />
    ) : moveLine ? (
      <WslMoveOrchestratorStatusLine
        distro={distro}
        environmentId={environment.id}
        host={moveHost}
        onRemoveHost={() => onRemove(environment)}
      />
    ) : undefined
  return (
    <ServerListRow
      sectionId={environment.id}
      name={environment.name}
      icon={<TerminalSquare className="size-4" />}
      chips={<ServerRowChip>{t('auto.components.settings.wslHosts.chip', 'WSL')}</ServerRowChip>}
      meta={
        <span
          className={
            offersRestart ||
            showsSteps ||
            shown !== status ||
            (deferred && isOrcadUpdateChatsDeferral(deferred.code))
              ? 'wrap-anywhere'
              : 'truncate'
          }
        >
          {deferred?.code === ORCAD_DISTRO_ID_UNPROVEN_DEFERRAL_CODE
            ? t(
                'auto.components.settings.wslHosts.distroIdUnproven',
                "This server started without the ID Windows gives this distro, so projects can't move here. Restart it to fix this."
              )
            : offersRestart
              ? t(
                  'auto.components.settings.wslHosts.notStartedAsWslHost',
                  "An SSH host started this server, so projects can't move here. Restart it as a WSL host to fix this."
                )
              : deferred && !leftoverServerFiles && (shown === status || confirmingUpdate)
                ? wslHostDeferredUpdateLine(deferred, t, confirmingUpdate)
                : `${unavailableLabel ?? getWslHostRowDetail(shown, t)}${
                    !unavailableLabel && detail && !moveSaysWhy ? ` — ${detail}` : ''
                  }`}
        </span>
      }
      status={getWslHostRowStatus(shown, unavailableLabel !== null, t)}
      footer={
        <>
          {unavailableLabel ? null : (
            <WslHostConnectOnLaunchSwitch
              checked={connectOnLaunch}
              disabled={onConnectOnLaunchChange === null}
              onCheckedChange={(enabled) => onConnectOnLaunchChange?.(enabled)}
            />
          )}
          {desktopSignedIn && !unavailableLabel && ready ? (
            <WslHostOrcaAccountNotice environmentId={environment.id} ready={ready} />
          ) : null}
          {/* Why: the overflow item alone went unfound (#53572); a running move's line speaks instead. */}
          {extraFooter ?? (offersMove ? <WslMoveHostRowOffer distro={distro} /> : null)}
        </>
      }
      stackPrimaryActionOnNarrow={offersRestart || leftoverServerFiles}
      primaryAction={
        offersRestart ? (
          <Button
            type="button"
            size="xs"
            variant="outline"
            disabled={connectingId !== null}
            onClick={() => onRestart(environment)}
          >
            {t('auto.components.settings.wslHosts.restartAsWslHost.button', 'Restart as WSL host')}
          </Button>
        ) : confirmingUpdate ? null : leftoverServerFiles ? (
          <WslHostSetAsideButton
            distro={distro}
            disabled={connectingId !== null}
            onClick={() => openWslHostSetAsideDialog({ environmentId: environment.id, distro })}
          />
        ) : updateAction ? (
          <WslHostDeferredUpdateButton
            deferred={deferred}
            disabled={connectingId !== null}
            onUpdate={(r) => void connect(environment.id, r.intent, r.pastLiveTerminals)}
            onConfirmFirst={() => setConfirmingForceId(confirmationId)}
          />
        ) : ready && !unavailableLabel ? null : (
          <Button
            type="button"
            size="xs"
            variant="ghost"
            disabled={connectDisabled}
            onClick={() => void connect(environment.id)}
          >
            {connectingId === environment.id ? <LoadingSpinner className="size-3" /> : null}
            {t('auto.components.settings.wslHosts.connect', 'Connect')}
          </Button>
        )
      }
      menuItems={
        <>
          {deferred?.forceable &&
          deferred.code !== ORCAD_UPDATE_LEGACY_CHATS_CODE &&
          updateAction !== 'update-keeping-terminals' &&
          (!isOrcadUncountedTerminalsDeferral(deferred.code) ||
            deferred.incumbentVersion !== undefined) ? (
            <DropdownMenuItem
              disabled={connectingId !== null}
              onSelect={() =>
                isOrcadUncountedTerminalsDeferral(deferred.code)
                  ? setConfirmingForceId(confirmationId)
                  : void connect(environment.id, 'force')
              }
            >
              {t('auto.components.settings.wslHosts.forceUpdate', 'Force update')}
            </DropdownMenuItem>
          ) : null}
          {(leftoverServerFiles ||
            (deferred && deferred.code !== ORCAD_HOST_NEWER_DEFERRAL_CODE)) &&
          !(ready && !unavailableLabel) ? (
            <DropdownMenuItem
              disabled={connectDisabled}
              onSelect={() => void connect(environment.id)}
            >
              {t('auto.components.settings.wslHosts.connect', 'Connect')}
            </DropdownMenuItem>
          ) : null}
          {!offersMove ? null : (
            <DropdownMenuItem
              onSelect={() => openWslMoveDialogFor(environment.orcadDeployment.distro)}
            >
              <FolderInput />
              {t('wslMove.entry.hostRow', 'Move projects from this distro…')}
            </DropdownMenuItem>
          )}
          <DropdownMenuItem
            variant="destructive"
            disabled={connectingId !== null}
            onSelect={() => onRemove(environment)}
          >
            <Trash2 />
            {t('auto.components.settings.serverList.remove', 'Remove…')}
          </DropdownMenuItem>
        </>
      }
    />
  )
}
