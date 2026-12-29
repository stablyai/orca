import { useCallback, useEffect, useRef, useState } from 'react'
import { DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { RefreshCw } from 'lucide-react'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { useTranslate } from '@/i18n/use-translate'
import type {
  WslHostAddResult,
  WslHostDistro
} from '../../../../../../shared/remote-runtime/wsl-hosts/wsl-host-types'
import { getWslHostServerFilesMissingLabel } from '@/runtime/hosts/wsl/wsl-host-row-status'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useWslHostsAcceptNewWork } from '../../../../runtime/hosts/wsl/use-wsl-hosts-enabled'
import { WslHostSetupFailureButtons } from '../../../wsl-move/WslHostSetupFailureButtons'
import { WslHostSetAsideButton } from '../../../wsl-host-set-aside/WslHostSetAsideButton'
import {
  useWslMoveOrchestratorStatus,
  wslMoveOrchestratorRecordFor
} from '../../../wsl-move/wsl-move-orchestrator-status'
import { wslAddHostSaysAutoMove } from './wsl-host-auto-move-copy'
import {
  canAddWslDistro,
  hasWsl2Distro,
  wsl1DistroReason,
  wslDistroStateLabel
} from './wsl-host-distro-model'

export function AddWslHostFormPanel({
  distros,
  loading,
  refreshing,
  selectedDistro,
  error,
  refusal = null,
  adding,
  addingDetail = null,
  serverFilesMissing,
  onSelectDistro,
  onRefresh,
  onSubmit,
  onSetAside = null,
  onCancel
}: {
  distros: readonly WslHostDistro[]
  loading: boolean
  refreshing: boolean
  selectedDistro: string
  error: string | null
  /** The refusal behind `error`, for the buttons that help with it. */
  refusal?: Extract<WslHostAddResult, { ok: false }> | null
  adding: boolean
  /** What the Add waits for, in place of the generic setup hint. */
  addingDetail?: string | null
  /** This build cannot run WSL hosts; nothing here may be chosen or submitted. */
  serverFilesMissing: boolean
  onSelectDistro: (name: string) => void
  /** Re-reads the registered distros, e.g. after `wsl --import` in another window. */
  onRefresh: () => void
  onSubmit: () => void
  /** The Add met an earlier server's leftover files; null when it did not. */
  onSetAside?: (() => void) | null
  onCancel: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const [listOpen, setListOpen] = useState(false)
  const footerGuard = useRowClickFooterGuard()
  const autoMovesBridgeProjects = useAppStoreKey('wslMoveAutoMovesBridgeProjects')
  const bridgeOffline = useAppStoreKey('wslBridgeOffline')
  const optedIn = useWslHostsAcceptNewWork()
  const moveRecords = useWslMoveOrchestratorStatus((s) => s.records)
  const moveChoicesLoaded = useWslMoveOrchestratorStatus((s) => s.choicesLoaded)
  const selected = distros.find((distro) => distro.name === selectedDistro)
  // The closed select hides each row's reason, so the first WSL 1 distro's is repeated below it.
  const wsl1Distro = distros.find((distro) => distro.version === 1)
  const noWsl2Distros = !loading && !serverFilesMissing && !error && !hasWsl2Distro(distros)
  const stopped = selected?.state === 'stopped' && canAddWslDistro(selected)
  const unverifiable = selected?.state === 'unverifiable' && canAddWslDistro(selected)
  // Only a chosen distro that never answered no may be promised an automatic move.
  const saysAutoMove =
    selectedDistro !== '' &&
    wslAddHostSaysAutoMove({
      autoMovesBridgeProjects,
      optedIn,
      choicesLoaded: moveChoicesLoaded,
      record: wslMoveOrchestratorRecordFor(moveRecords, selectedDistro)
    })
  return (
    <>
      <DialogHeader>
        <DialogTitle>
          {t('auto.components.sidebar.AddWslHostFormPanel.title', 'Add WSL distro')}
        </DialogTitle>
        <DialogDescription>
          {saysAutoMove
            ? t(
                'auto.components.sidebar.AddWslHostFormPanel.descriptionAutoMove',
                'Git, files and terminals run natively in Linux. Your WSL projects move here once their terminals are idle.'
              )
            : bridgeOffline
              ? t(
                  'auto.components.sidebar.AddWslHostFormPanel.descriptionOffline',
                  'Git, files and terminals run natively in Linux. WSL projects opened from Windows are offline until you choose Move to … host in their project menu.'
                )
              : t(
                  'auto.components.sidebar.AddWslHostFormPanel.descriptionMoveFromSidebar',
                  'Git, files and terminals run natively in Linux. Existing WSL projects stay on Windows until you choose Move to … host in their project menu.'
                )}
        </DialogDescription>
      </DialogHeader>

      <div className="space-y-1.5">
        <div className="flex items-center justify-between gap-2">
          <Label htmlFor="add-wsl-distro">
            {t('auto.components.sidebar.AddWslHostFormPanel.distro', 'Distro')}
          </Label>
          {serverFilesMissing ? null : (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              onClick={onRefresh}
              disabled={adding || refreshing}
            >
              {refreshing ? <LoadingSpinner className="size-3" /> : <RefreshCw />}
              {t('auto.components.sidebar.AddWslHostFormPanel.refresh', 'Refresh')}
            </Button>
          )}
        </div>
        <Select
          open={listOpen}
          onOpenChange={setListOpen}
          value={selectedDistro}
          // Radix resets its hidden native select to empty; ignore this non-user choice.
          onValueChange={(name) => name && onSelectDistro(name)}
          disabled={adding || loading || serverFilesMissing}
        >
          <SelectTrigger id="add-wsl-distro" className="w-full">
            <SelectValue
              placeholder={
                loading
                  ? t(
                      'auto.components.sidebar.AddWslHostFormPanel.loading',
                      'Looking for WSL distros…'
                    )
                  : t('auto.components.sidebar.AddWslHostFormPanel.placeholder', 'Choose a distro')
              }
            />
          </SelectTrigger>
          <SelectContent>
            {distros.map((distro) => {
              const addable = canAddWslDistro(distro)
              return (
                <SelectItem
                  key={distro.name}
                  value={distro.name}
                  disabled={!addable}
                  // Unaddable rows still close the list so it never stays over the footer.
                  className={addable ? undefined : 'data-[disabled]:pointer-events-auto'}
                  onClick={
                    addable
                      ? undefined
                      : (event) => {
                          footerGuard.arm({ x: event.clientX, y: event.clientY })
                          setListOpen(false)
                        }
                  }
                >
                  <span className="flex min-w-0 flex-col">
                    <span className="flex min-w-0 items-center gap-2">
                      <span className="truncate">{distro.name}</span>
                      <span className="text-muted-foreground">
                        {wslDistroStateLabel(distro, t)}
                      </span>
                    </span>
                    {distro.version === 1 ? (
                      <span className="text-2xs text-muted-foreground">
                        {wsl1DistroReason(distro.name, t)}
                      </span>
                    ) : null}
                  </span>
                </SelectItem>
              )
            })}
          </SelectContent>
        </Select>
        {serverFilesMissing ? (
          <p role="alert" className="text-xs text-destructive">
            {getWslHostServerFilesMissingLabel(t)}
          </p>
        ) : null}
        {noWsl2Distros ? (
          <div className="space-y-0.5 rounded-md border border-border bg-muted/30 px-3 py-2">
            <p className="text-xs font-medium">
              {t(
                'auto.components.sidebar.AddWslHostFormPanel.noWsl2Title',
                'No WSL 2 distros found'
              )}
            </p>
            <p className="text-2xs text-muted-foreground">
              {t(
                'auto.components.sidebar.AddWslHostFormPanel.noWsl2Install',
                'Install one from a Windows terminal with {{command}}, then choose Refresh.',
                { command: 'wsl --install' }
              )}
            </p>
          </div>
        ) : null}
        {wsl1Distro ? (
          <p className="text-xs text-muted-foreground">{wsl1DistroReason(wsl1Distro.name, t)}</p>
        ) : null}
        {stopped ? (
          <p className="text-xs text-muted-foreground">
            {t(
              'auto.components.sidebar.AddWslHostFormPanel.stoppedHint',
              '{{value0}} is stopped. Adding it starts it.',
              { value0: selected.name }
            )}
          </p>
        ) : null}
        {unverifiable ? (
          <p className="text-xs text-muted-foreground">
            {t(
              'auto.components.sidebar.AddWslHostFormPanel.unverifiableHint',
              'WSL didn’t say whether {{value0}} is running. Adding it starts it if needed.',
              { value0: selected.name }
            )}
          </p>
        ) : null}
        {adding ? (
          <p className="text-xs text-muted-foreground" aria-live="polite">
            {addingDetail ??
              t(
                'auto.components.sidebar.AddWslHostFormPanel.addingHint',
                'Installing and starting the Orca server in the distro. The first time can take a minute.'
              )}
          </p>
        ) : null}
        {error ? (
          <p role="alert" className="text-xs text-destructive wrap-anywhere">
            {error}
          </p>
        ) : null}
        {error && refusal ? (
          <WslHostSetupFailureButtons
            refusal={refusal}
            onLeave={(openSettings) => {
              onCancel()
              openSettings()
            }}
          />
        ) : null}
        {error && onSetAside ? (
          <WslHostSetAsideButton
            distro={selectedDistro}
            disabled={adding || selectedDistro === ''}
            onClick={onSetAside}
          />
        ) : null}
      </div>

      <DialogFooter
        className="sm:justify-between"
        onClickCapture={(event) => {
          if (footerGuard.blocks(event)) {
            event.preventDefault()
            event.stopPropagation()
          }
        }}
      >
        <span />
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button type="button" variant="outline" onClick={onCancel} disabled={adding}>
            {t('auto.components.sidebar.AddRemoteHostDialog.cancel', 'Cancel')}
          </Button>
          <Button
            type="button"
            onClick={onSubmit}
            disabled={adding || serverFilesMissing || !canAddWslDistro(selected)}
          >
            {adding ? <LoadingSpinner className="size-4" /> : null}
            {adding
              ? t('auto.components.sidebar.AddWslHostFormPanel.adding', 'Setting up…')
              : stopped
                ? t('auto.components.sidebar.AddWslHostFormPanel.startAndAdd', 'Start and add')
                : t('auto.components.sidebar.AddWslHostFormPanel.add', 'Add host')}
          </Button>
        </div>
      </DialogFooter>
    </>
  )
}

type Point = { x: number; y: number }

/** Where an unaddable row closed the list; a double-click's second half must not hit the footer under it. */
function useRowClickFooterGuard(): {
  arm: (point: Point) => void
  blocks: (event: React.MouseEvent) => boolean
} {
  const spot = useRef<Point | null>(null)
  const release = useRef<((event: PointerEvent) => void) | null>(null)
  const disarm = useCallback(() => {
    spot.current = null
    if (release.current) {
      window.removeEventListener('pointermove', release.current)
      window.removeEventListener('pointerdown', release.current, true)
      release.current = null
    }
  }, [])
  useEffect(() => disarm, [disarm])
  const arm = useCallback(
    (point: Point) => {
      spot.current = point
      if (release.current) {
        return
      }
      // Touch taps send no pointermove, so a press elsewhere also releases the spot.
      release.current = (event) => {
        if (spot.current && !nearPoint(event, spot.current)) {
          disarm()
        }
      }
      window.addEventListener('pointermove', release.current)
      window.addEventListener('pointerdown', release.current, true)
    },
    [disarm]
  )
  // A drifting second tap releases the spot, so the browser's own double-click count also blocks.
  const blocks = (event: React.MouseEvent): boolean =>
    event.detail >= 2 || (event.detail !== 0 && spot.current !== null)
  return { arm, blocks }
}

function nearPoint(event: { clientX: number; clientY: number }, point: Point): boolean {
  return Math.abs(event.clientX - point.x) <= 4 && Math.abs(event.clientY - point.y) <= 4
}
