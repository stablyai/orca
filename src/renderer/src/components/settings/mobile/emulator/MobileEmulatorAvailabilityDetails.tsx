import { CheckCircle2, CircleAlert, FolderOpen, X } from 'lucide-react'
import type React from 'react'
import { toast } from 'sonner'
import { Button } from '../../../ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { emulatorMessageText } from '@/lib/simulator/launch/emulator-error-copy'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'

type CodedMessage = { message?: string; messageCode?: unknown; messageParams?: unknown }

type EmulatorAvailability = {
  platform: string
  simctl: { ok: boolean } & CodedMessage
  serveSim: { ok: boolean } & CodedMessage
  android: { sdkFound: boolean; sdkPath?: string } & CodedMessage
}

type MobileEmulatorAvailabilityDetailsProps = {
  local?: boolean
  availability: EmulatorAvailability | null
  configuredPath?: string | null
  onSetAndroidSdkPath: (path: string | null) => void | Promise<void>
}

const ANDROID_STUDIO_URL = 'https://developer.android.com/studio'

function ToolchainStatusIcon({ ok }: { ok: boolean }): React.JSX.Element {
  return ok ? (
    <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-status-success" />
  ) : (
    <CircleAlert className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
  )
}

function ToolchainStatusRow({
  ok,
  title,
  detail,
  actions
}: {
  ok: boolean
  title: string
  detail: React.ReactNode
  actions?: React.ReactNode
}): React.JSX.Element {
  return (
    <div className="flex items-start gap-3 py-2">
      <ToolchainStatusIcon ok={ok} />
      <div className="min-w-0 flex-1 space-y-1">
        <div className="text-sm font-medium text-foreground">{title}</div>
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2">
          <div className="min-w-0 grow basis-44 wrap-anywhere text-xs text-muted-foreground">
            {detail}
          </div>
          {actions ? <div className="flex max-w-full flex-wrap gap-1">{actions}</div> : null}
        </div>
      </div>
    </div>
  )
}

const sdkPathActionClassName = 'h-6 px-2 text-muted-foreground hover:text-foreground'

export function MobileEmulatorAvailabilityDetails({
  availability,
  local = true,
  configuredPath,
  onSetAndroidSdkPath
}: MobileEmulatorAvailabilityDetailsProps): React.JSX.Element | null {
  const t = useTranslate()
  if (!availability) {
    return null
  }
  const android = availability.android ?? { sdkFound: false, sdkPath: undefined, message: '' }
  const iosOk = Boolean(availability.simctl?.ok && availability.serveSim?.ok)
  const showIos = availability.platform === 'darwin'

  const handleLocate = async (): Promise<void> => {
    try {
      const picked = await window.api.shell.pickDirectory({
        defaultPath: android.sdkPath ?? configuredPath ?? undefined
      })
      if (picked) {
        await onSetAndroidSdkPath(picked)
      }
    } catch (error) {
      toast.error(
        readIpcErrorDetail(error) ??
          t(
            'auto.components.settings.MobileEmulatorSdkStatus.63fe73a1ea',
            'Could not update Android SDK folder.'
          )
      )
    }
  }

  const handleClear = async (): Promise<void> => {
    try {
      await onSetAndroidSdkPath(null)
    } catch (error) {
      toast.error(
        readIpcErrorDetail(error) ??
          t(
            'auto.components.settings.MobileEmulatorSdkStatus.63fe73a1ea',
            'Could not update Android SDK folder.'
          )
      )
    }
  }

  return (
    <div className="mt-3">
      <div className="divide-y divide-border/40 rounded-md border border-border/50 px-3">
        <ToolchainStatusRow
          ok={android.sdkFound}
          title={t('auto.components.settings.MobileEmulatorSdkStatus.027cbf668a', 'Android SDK')}
          detail={
            android.sdkFound ? (
              <>
                {configuredPath
                  ? t(
                      'auto.components.settings.MobileEmulatorSdkStatus.f6d080d128',
                      'Using configured path'
                    )
                  : t(
                      'auto.components.settings.MobileEmulatorSdkStatus.7fe4bd5907',
                      'Detected at'
                    )}{' '}
                <code className="rounded bg-muted px-1 py-0.5">{android.sdkPath}</code>
              </>
            ) : (
              emulatorMessageText(android) ||
              t(
                'auto.components.settings.MobileEmulatorSdkStatus.2784f0b22d',
                'Not found. Install Android Studio, then create a Virtual Device.'
              )
            )
          }
          actions={
            local && (
              <>
                {!android.sdkFound ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={(event) => openAppHttpLink(ANDROID_STUDIO_URL, { event })}
                  >
                    {t(
                      'auto.components.settings.MobileEmulatorSdkStatus.b94ff260e6',
                      'Download Android Studio'
                    )}
                  </Button>
                ) : null}
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  onClick={() => void handleLocate()}
                  className={sdkPathActionClassName}
                >
                  <FolderOpen className="size-3" />
                  {t(
                    'auto.components.settings.MobileEmulatorSdkStatus.18925b082d',
                    'Locate SDK folder'
                  )}
                </Button>
                {configuredPath ? (
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    onClick={() => void handleClear()}
                    className={sdkPathActionClassName}
                  >
                    <X className="size-3" />
                    {t('auto.components.settings.MobileEmulatorSdkStatus.8c52684db8', 'Clear')}
                  </Button>
                ) : null}
              </>
            )
          }
        />

        {showIos ? (
          <ToolchainStatusRow
            ok={iosOk}
            title={t(
              'auto.components.settings.MobileEmulatorSdkStatus.76eb88b88e',
              'iOS Simulator (Xcode)'
            )}
            detail={
              iosOk
                ? t('auto.components.settings.MobileEmulatorSdkStatus.c6f3ea4f12', 'Ready')
                : emulatorMessageText(
                    [availability.simctl, availability.serveSim].find((check) => check?.message) ??
                      {}
                  ) ||
                  t(
                    'auto.components.settings.MobileEmulatorSdkStatus.e4f14b50d7',
                    'Install Xcode and add an iOS Simulator runtime.'
                  )
            }
          />
        ) : null}
      </div>
    </div>
  )
}
