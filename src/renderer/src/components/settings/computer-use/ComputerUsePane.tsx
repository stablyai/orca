import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Accessibility, Camera, RefreshCw, ShieldCheck } from 'lucide-react'
import { useStatusAnnouncement } from '@/hooks/use-status-announcement'
import { toast } from 'sonner'
import type {
  ComputerUsePermissionId,
  ComputerUsePermissionState
} from '../../../../../shared/computer/computer-use-permissions-types'
import { ORCA_CLOUD_TEAM_POLICY_FLAGS } from '../../../../../shared/orca-profiles/orca-cloud-team-policy'
import { useAppStore } from '@/store/index'
import { useOrcaTeamFeatureBlocked } from '@/lib/orca-team-policy'
import { Button } from '../../ui/button'
import { Badge } from '../../ui/badge'
import {
  ComputerUsePermissionRow,
  type ComputerUsePermissionDefinition
} from './ComputerUsePermissionRow'
import { computerUseSetupSummary } from './computer-use-setup-summary'
import { ComputerUseSkillSetupPanel } from './ComputerUseSkillSetupPanel'
import { AppshotSettings } from './AppshotSettings'
import { SettingsGroup } from '../section-layout/SettingsGroup'
import { SettingsRow } from '../form-controls/SettingsFormControls'
import { COMPUTER_USE_SETTINGS_TARGET_ID } from './computer-use-search'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'

const PERMISSIONS: ComputerUsePermissionDefinition[] = [
  {
    id: 'accessibility',
    labelKey: 'auto.components.settings.ComputerUsePane.6b5a2cd3a5',
    labelDefault: 'Accessibility',
    descriptionKey: 'auto.components.settings.ComputerUsePane.4d03dec2d0',
    descriptionDefault: 'Read app interface trees and perform requested actions.',
    icon: <Accessibility className="size-4" />
  },
  {
    id: 'screenshots',
    labelKey: 'auto.components.settings.ComputerUsePane.07bbe4c4cb',
    labelDefault: 'Screenshots',
    descriptionKey: 'auto.components.settings.ComputerUsePane.0c9a33f468',
    descriptionDefault: 'Capture app windows so agents can inspect visual state.',
    icon: <Camera className="size-4" />
  }
]

export function ComputerUsePane(): React.JSX.Element {
  const t = useTranslate()
  const blocked = useOrcaTeamFeatureBlocked(ORCA_CLOUD_TEAM_POLICY_FLAGS.computerUse)
  if (blocked) {
    return (
      <SettingsGroup id={COMPUTER_USE_SETTINGS_TARGET_ID}>
        <SettingsRow
          label={t('settings.computerUse.teamDisabled', 'Computer Use is turned off by your team.')}
          control={null}
        />
      </SettingsGroup>
    )
  }
  return <ComputerUseSetup />
}

function ComputerUseSetup(): React.JSX.Element {
  const t = useTranslate()
  const [platform, setPlatform] = useState<NodeJS.Platform | null>(null)
  const [states, setStates] = useState<ComputerUsePermissionState[]>([])
  const [loading, setLoading] = useState(true)
  const [pendingId, setPendingId] = useState<ComputerUsePermissionId | null>(null)
  const [resetting, setResetting] = useState(false)
  // Permission resets invalidate older status probes.
  const resettingRef = useRef(false)
  const permissionOperationSequence = useRef(0)
  const mountedRef = useRef(true)
  const [helperUnavailableReason, setHelperUnavailableReason] = useState<string | null>(null)

  const stateById = useMemo(
    () => new Map(states.map((state) => [state.id, state.status] as const)),
    [states]
  )
  const grantedCount = PERMISSIONS.filter(
    (permission) => stateById.get(permission.id) === 'granted'
  ).length
  const allGranted = grantedCount === PERMISSIONS.length
  const feedback = useStatusAnnouncement(
    4000,
    allGranted ? 'sr-only' : 'block text-xs text-muted-foreground'
  )
  const checking = loading && states.length === 0
  const setupUnavailable = helperUnavailableReason !== null
  const resetAccessDisabled =
    resetting || loading || states.length === 0 || pendingId !== null || setupUnavailable
  const summary = computerUseSetupSummary(
    { checking, helperUnavailableReason, missingCount: PERMISSIONS.length - grantedCount },
    t
  )

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      permissionOperationSequence.current += 1
    }
  }, [])

  const refresh = useCallback(async (): Promise<void> => {
    if (resettingRef.current) {
      return
    }

    const operationId = ++permissionOperationSequence.current
    setLoading(true)
    try {
      const result = await window.api.computerUsePermissions.getStatus()
      if (operationId !== permissionOperationSequence.current || !mountedRef.current) {
        return
      }
      setPlatform(result.platform)
      setStates(result.permissions)
      setHelperUnavailableReason(result.helperUnavailableReason)
    } catch (error) {
      if (operationId !== permissionOperationSequence.current || !mountedRef.current) {
        return
      }
      toast.error(
        readIpcErrorDetail(error) ??
          translate(
            'auto.components.settings.ComputerUsePane.2168fa5ab0',
            'Could not load Computer Use permissions'
          )
      )
    } finally {
      if (operationId === permissionOperationSequence.current && mountedRef.current) {
        setLoading(false)
      }
    }
  }, [])

  useEffect(() => {
    void refresh()
  }, [refresh])

  // Refresh after returning from System Settings instead of polling an idle pane.
  useEffect(() => {
    const onFocus = (): void => {
      void refresh()
    }
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [refresh])

  const openPermission = async (id: ComputerUsePermissionId): Promise<void> => {
    useAppStore.getState().recordFeatureInteraction('computer-use-setup')
    feedback.clear()
    setPendingId(id)
    try {
      const result = await window.api.computerUsePermissions.openSetup({ id })
      if (!mountedRef.current) {
        return
      }
      if (result.launchQueued) {
        toast.message(
          t(
            'auto.components.settings.ComputerUsePane.794807aa21',
            'Queued macOS Privacy & Security; a newer request or a reset may replace it'
          )
        )
      } else if (result.launchedHelper) {
        toast.message(
          t(
            'auto.components.settings.ComputerUsePane.697005758f',
            'Opened macOS Privacy & Security'
          )
        )
      } else {
        feedback.announce(
          result.platform === 'darwin'
            ? t(
                'auto.components.settings.ComputerUsePane.740766c291',
                'Computer Use setup is already complete'
              )
            : t(
                'auto.components.settings.ComputerUsePane.7801ac08ec',
                'Computer Use permissions are only required on macOS'
              )
        )
      }
    } catch (error) {
      if (mountedRef.current) {
        toast.error(
          readIpcErrorDetail(error) ??
            t(
              'auto.components.settings.ComputerUsePane.5c45349665',
              'Could not open Computer Use permissions'
            )
        )
      }
    } finally {
      if (mountedRef.current) {
        setPendingId(null)
      }
    }
  }

  const resetAccess = async (): Promise<void> => {
    if (resettingRef.current) {
      return
    }

    feedback.clear()
    resettingRef.current = true
    const operationId = ++permissionOperationSequence.current
    setResetting(true)
    try {
      const result = await window.api.computerUsePermissions.reset()
      if (operationId !== permissionOperationSequence.current) {
        return
      }
      if (!mountedRef.current) {
        return
      }
      setPlatform(result.platform)
      setStates(result.permissions)
      setHelperUnavailableReason(result.helperUnavailableReason)
      feedback.announce(
        t('auto.components.settings.ComputerUsePane.f189f448a3', 'Reset Computer Use access')
      )
    } catch (error) {
      if (operationId !== permissionOperationSequence.current || !mountedRef.current) {
        return
      }
      toast.error(
        readIpcErrorDetail(error) ??
          t(
            'auto.components.settings.ComputerUsePane.3383ea1aab',
            'Could not reset Computer Use permissions'
          )
      )
    } finally {
      if (operationId === permissionOperationSequence.current && mountedRef.current) {
        resettingRef.current = false
        setResetting(false)
        setLoading(false)
      }
    }
  }

  const isMac = platform === null || platform === 'darwin'

  return (
    <div className="space-y-10">
      {isMac ? (
        <SettingsGroup id={COMPUTER_USE_SETTINGS_TARGET_ID}>
          <div className="flex flex-wrap items-start justify-between gap-4 py-4">
            <div className="space-y-1">
              <div className="flex items-center gap-2 text-sm font-medium">
                <ShieldCheck className="size-4" />
                {summary.title}
                {allGranted ? (
                  <Badge
                    variant="outline"
                    className="border-emerald-500/30 text-emerald-700 dark:text-emerald-300"
                  >
                    {t('auto.components.settings.ComputerUsePane.0c29da5805', 'Ready')}
                  </Badge>
                ) : null}
              </div>
              <p className="text-xs text-muted-foreground">{summary.description}</p>
              {feedback.statusRegion}
            </div>
            <Button
              variant="outline"
              size="sm"
              className="shrink-0 gap-1.5"
              disabled={resetting}
              onClick={() => void refresh()}
            >
              <RefreshCw className={`size-3.5 ${loading ? 'animate-spin' : ''}`} />
              {t('auto.components.settings.ComputerUsePane.d95d1cfab8', 'Refresh')}
            </Button>
          </div>

          {PERMISSIONS.map((permission) => {
            const status = stateById.get(permission.id)
            const pending = pendingId === permission.id

            return (
              <ComputerUsePermissionRow
                key={permission.id}
                permission={permission}
                status={status}
                disabled={
                  resetting ||
                  pending ||
                  status === 'unsupported' ||
                  helperUnavailableReason !== null
                }
                onOpen={() => void openPermission(permission.id)}
              />
            )
          })}
          <button
            type="button"
            disabled={resetAccessDisabled}
            onClick={() => void resetAccess()}
            className="mb-3 ml-auto block w-28 text-right text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground disabled:pointer-events-none disabled:opacity-50"
          >
            {resetting
              ? t('auto.components.settings.ComputerUsePane.506f2acf7a', 'Resetting access...')
              : t('auto.components.settings.ComputerUsePane.6b17602073', 'Reset access')}
          </button>
        </SettingsGroup>
      ) : null}
      <AppshotSettings disabled={setupUnavailable} />

      <SettingsGroup id={isMac ? undefined : COMPUTER_USE_SETTINGS_TARGET_ID}>
        {/* The inline panel adds pt-1.5 of its own; this evens the top inset with the bottom. */}
        <div className="pb-4 pt-2.5">
          <ComputerUseSkillSetupPanel />
        </div>
      </SettingsGroup>
    </div>
  )
}
