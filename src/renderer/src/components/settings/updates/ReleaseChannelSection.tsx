import type React from 'react'
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Download, Loader2, RefreshCw } from 'lucide-react'
import { toast } from 'sonner'
import { useAppStore } from '../../../store/index'
import { Button } from '../../ui/button'
import { ReleaseBuildPicker } from './ReleaseBuildPicker'
import { useTranslate } from '@/i18n/use-translate'
import { SettingsSegmentedControl } from '../form-controls/SettingsFormControls'
import {
  getReleaseChannelLabel,
  updaterMessageText
} from '@/app-shell/updates/updater-message-copy'
import { errorMessage } from '../../../../../shared/errors/error-message'
import type { UpdaterCodedMessage } from '../../../../../shared/updater/updater-failure-copy'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import {
  DEV_CHANNEL_PLATFORM_LABEL,
  RELEASE_CHANNELS,
  getVersionChannel,
  isChannelSupportedOnPlatform,
  requiresManualDevChannelInstall,
  type ReleaseBuild,
  type ReleaseChannel
} from '../../../../../shared/updater/release-channel'

export function ReleaseChannelSection(): React.JSX.Element {
  const t = useTranslate()
  const updateStatus = useAppStore((s) => s.updateStatus)
  const releaseChannelOverride = useAppStore((s) => s.releaseChannelOverride)
  const setReleaseChannelOverride = useAppStore((s) => s.setReleaseChannelOverride)

  const [appVersion, setAppVersion] = useState<string | null>(null)
  const [builds, setBuilds] = useState<ReleaseBuild[] | null>(null)
  const [loadError, setLoadError] = useState<UpdaterCodedMessage | null>(null)
  const [loading, setLoading] = useState(false)
  const [selectedTag, setSelectedTag] = useState<string | null>(null)
  const [settledOnce, setSettledOnce] = useState(false)
  const [rowRetryActive, setRowRetryActive] = useState(false)
  const channelLabelId = useId()
  const triggerRef = useRef<HTMLButtonElement>(null)
  const rowRefreshRef = useRef<HTMLButtonElement>(null)
  const restoreFocusTarget = useRef<'trigger' | 'rowRefresh' | null>(null)
  const prevChannelRef = useRef<ReleaseChannel | null>(null)

  const platform = getShortcutPlatform()
  const arch = window.api?.platform?.get?.()?.arch
  const runningChannel = appVersion ? getVersionChannel(appVersion) : null
  const requestedChannel = releaseChannelOverride ?? runningChannel ?? 'stable'
  // Synced Mac profiles can carry unsupported hourly channels; fall back instead of offering uninstallable builds.
  const activeChannel = isChannelSupportedOnPlatform(requestedChannel, platform, arch)
    ? requestedChannel
    : 'stable'
  const busy = updateStatus.state === 'checking' || updateStatus.state === 'downloading'

  // Without the running version there is no channel to compare against; a failure shows where the
  // build list would have been, and the list's Refresh retries it.
  // Only the newest lookup may settle, so a slow earlier one can't overwrite a retry.
  const versionRequest = useRef(0)
  const [versionLoading, setVersionLoading] = useState(false)
  const loadVersion = useCallback((): void => {
    const request = ++versionRequest.current
    const current = (): boolean => request === versionRequest.current
    setVersionLoading(true)
    void window.api.updater
      .getVersion()
      .then(
        (version) => {
          if (current()) {
            setLoadError(null)
            setAppVersion(version)
            if (getVersionChannel(version) === null) {
              setRowRetryActive(false)
            }
          }
        },
        (error: unknown) => {
          if (current()) {
            setLoadError({ message: errorMessage(error) })
            setRowRetryActive(false)
          }
        }
      )
      .finally(() => {
        if (current()) {
          setVersionLoading(false)
        }
      })
  }, [])
  useEffect(loadVersion, [loadVersion])

  // Version resolution and rapid clicks can overlap loads; reject earlier requests that finish on the wrong channel.
  const latestRequestRef = useRef(0)

  const loadBuilds = useCallback(
    async (
      channel: ReleaseChannel,
      options?: { force?: boolean; preserveSelection?: boolean }
    ): Promise<void> => {
      const requestId = latestRequestRef.current + 1
      latestRequestRef.current = requestId
      const isStale = (): boolean => latestRequestRef.current !== requestId
      setLoading(true)
      setLoadError(null)
      try {
        const result = await window.api.updater.listBuilds(channel, { force: options?.force })
        if (isStale()) {
          return
        }
        if (result.ok) {
          setBuilds(result.builds)
          setSelectedTag((current) => {
            if (!options?.preserveSelection) {
              return result.builds[0]?.tag ?? null
            }
            return current !== null && result.builds.some((build) => build.tag === current)
              ? current
              : null
          })
        } else {
          setBuilds(null)
          setSelectedTag(null)
          setLoadError(result)
        }
      } catch (error) {
        if (isStale()) {
          return
        }
        setBuilds(null)
        setSelectedTag(null)
        setLoadError({ message: errorMessage(error) })
      } finally {
        // Only the newest request may clear loading; old completions must not flash No builds.
        if (!isStale()) {
          setLoading(false)
          setSettledOnce(true)
          setRowRetryActive(false)
        }
      }
    },
    []
  )

  // Wait for the running version/channel before loading; a stable-placeholder request would be discarded.
  useEffect(() => {
    // A build that isn't a release version has no channel to switch from, so nothing is offered.
    if (appVersion === null || runningChannel === null) {
      return
    }
    const channelChanged =
      prevChannelRef.current !== null && prevChannelRef.current !== activeChannel
    prevChannelRef.current = activeChannel
    // Preserve row-retry focus handoff across the initial version-to-build chain; clear on channel switches.
    if (channelChanged) {
      restoreFocusTarget.current = null
      setRowRetryActive(false)
    }
    setSettledOnce(false)
    setBuilds(null)
    setSelectedTag(null)
    void loadBuilds(activeChannel)
  }, [activeChannel, appVersion, runningChannel, loadBuilds])

  const selectedBuild = useMemo(
    () => builds?.find((build) => build.tag === selectedTag) ?? null,
    [builds, selectedTag]
  )

  const handleSwitchTo = (build: ReleaseBuild): void => {
    void window.api.updater
      .check({ channel: build.channel, targetTag: build.tag })
      .catch((error) => {
        toast.error(
          t(
            'auto.components.settings.ReleaseChannelSection.switchFailed',
            'Could not switch to that build.'
          ),
          { description: String((error as Error)?.message ?? error) }
        )
      })
  }

  const isRunningBuild = selectedBuild?.version === appVersion
  // Signed Windows builds reject unsigned dev installers through publisher validation; entry to dev requires manual download, while returns work normally.
  const needsManualInstall = requiresManualDevChannelInstall({
    platform,
    runningChannel,
    targetChannel: activeChannel
  })

  const handleDownloadInstaller = (build: ReleaseBuild): void => {
    // Fall back to release assets when installer naming is unexpected.
    void window.api.shell.openUrl(build.installerUrl ?? build.releaseUrl)
  }

  // A version that resolved but isn't a release version leaves the picker off; say why.
  const shownError =
    loadError ??
    (appVersion !== null && runningChannel === null
      ? {
          message: t(
            'settings.about.channel.unknownVersion',
            "Orca {{version}} isn't a release build, so its channel can't be changed here.",
            { version: appVersion }
          )
        }
      : null)
  const title = t('settings.about.channel.title', 'Channel')
  const platformLabel = t(
    'auto.components.settings.ReleaseChannelSection.devChannelPlatforms',
    DEV_CHANNEL_PLATFORM_LABEL
  )

  const hasBuilds = Boolean(builds && builds.length > 0)
  // Keep row Refresh mounted through empty/error retries and version-to-build recovery so focus stays stable.
  const showRowRefresh = !hasBuilds && (settledOnce || shownError !== null || rowRetryActive)
  const refreshing = loading || versionLoading

  useLayoutEffect(() => {
    if (refreshing) {
      return
    }
    const doc = triggerRef.current?.ownerDocument ?? rowRefreshRef.current?.ownerDocument
    const active = doc?.activeElement ?? null
    const focusDropped = active === null || active === doc?.body
    const focusInClosingPicker =
      active instanceof Element && Boolean(active.closest('[data-slot="popover-content"]'))
    if (hasBuilds && restoreFocusTarget.current === 'trigger') {
      restoreFocusTarget.current = null
      if (focusDropped) {
        triggerRef.current?.focus()
      }
    } else if (!hasBuilds && showRowRefresh && restoreFocusTarget.current === 'rowRefresh') {
      restoreFocusTarget.current = null
      if (focusDropped || focusInClosingPicker) {
        rowRefreshRef.current?.focus()
      }
    } else if (hasBuilds && restoreFocusTarget.current === 'rowRefresh') {
      // Populated picker refresh stayed populated; focus never left the picker.
      restoreFocusTarget.current = null
    } else if (!hasBuilds && settledOnce && restoreFocusTarget.current === 'trigger') {
      // Row retry settled empty or failed; row Refresh remained mounted.
      restoreFocusTarget.current = null
    }
  }, [hasBuilds, refreshing, settledOnce, showRowRefresh])

  const clearPendingFocus = useCallback((): void => {
    restoreFocusTarget.current = null
  }, [])

  const handleRefresh = (source: 'row' | 'picker'): void => {
    if (refreshing) {
      return
    }
    restoreFocusTarget.current = source === 'row' ? 'trigger' : 'rowRefresh'
    if (source === 'row') {
      setRowRetryActive(true)
    }
    if (runningChannel === null) {
      loadVersion()
    } else {
      void loadBuilds(activeChannel, { force: true, preserveSelection: hasBuilds })
    }
  }
  const errorText = shownError ? updaterMessageText(shownError) : null
  const unvettedWarning = t(
    'settings.about.channel.unvetted',
    'Unvetted builds can break. Downgrades allowed.'
  )

  return (
    <>
      <div data-settings-row="" className="@container/channel-row">
        <div className="flex items-center justify-between gap-3 @max-[360px]/channel-row:flex-col @max-[360px]/channel-row:items-stretch @max-[360px]/channel-row:gap-2">
          <span id={channelLabelId} className="text-sm font-medium">
            {title}
          </span>
          <div className="shrink-0 @max-[360px]/channel-row:w-full @max-[360px]/channel-row:[&_[role=radiogroup]]:flex @max-[360px]/channel-row:[&_[role=radiogroup]]:w-full @max-[360px]/channel-row:[&_[role=radio]]:flex-1">
            <SettingsSegmentedControl
              value={activeChannel}
              // Selecting the running channel clears the override so browsing cannot permanently pin background checks.
              onChange={(channel) => {
                setReleaseChannelOverride(channel === runningChannel ? null : channel)
              }}
              ariaLabelledBy={channelLabelId}
              size="sm"
              options={RELEASE_CHANNELS.map((channel) => {
                const supported = isChannelSupportedOnPlatform(channel, platform, arch)
                return {
                  value: channel,
                  label: getReleaseChannelLabel(channel, t),
                  // Until the running channel is known, picking one can't tell "clear the override" from "pin this channel".
                  disabled: runningChannel === null || !supported,
                  tooltip: supported ? undefined : platformLabel
                }
              })}
            />
          </div>
        </div>
      </div>
      <div data-settings-row="" className="@container/build-row">
        <div className="flex items-center gap-2 @max-[360px]/build-row:flex-col @max-[360px]/build-row:items-stretch">
          <div className="flex min-w-0 flex-1">
            <ReleaseBuildPicker
              key={activeChannel}
              triggerRef={triggerRef}
              builds={builds ?? []}
              selectedTag={selectedTag}
              runningVersion={appVersion}
              onSelect={setSelectedTag}
              onRefresh={() => handleRefresh('picker')}
              onRefreshFocusLost={clearPendingFocus}
              refreshing={refreshing}
              disabled={runningChannel === null || !hasBuilds}
              placeholder={
                hasBuilds
                  ? t('auto.components.settings.ReleaseBuildPicker.build', 'Build')
                  : loading || (builds === null && shownError === null)
                    ? t(
                        'auto.components.settings.ReleaseChannelSection.loadingBuilds',
                        'Loading builds…'
                      )
                    : t(
                        'auto.components.settings.ReleaseChannelSection.noBuilds',
                        'No builds found'
                      )
              }
            />
          </div>
          <div className="flex shrink-0 items-center justify-end gap-2">
            {showRowRefresh ? (
              <Button
                ref={rowRefreshRef}
                variant="ghost"
                size="icon-sm"
                type="button"
                aria-label={t(
                  'auto.components.settings.ReleaseChannelSection.refresh',
                  'Refresh build list'
                )}
                // Keep focus on the button while retrying; click guard enforces aria-disabled.
                aria-disabled={refreshing}
                onClick={() => handleRefresh('row')}
                onBlur={(event) => {
                  // Only a real focus move to another control forfeits focus handoff.
                  if (event.relatedTarget !== null) {
                    clearPendingFocus()
                  }
                }}
              >
                {refreshing ? <Loader2 className="animate-spin" /> : <RefreshCw />}
              </Button>
            ) : null}
            <Button
              variant="outline"
              size="sm"
              type="button"
              disabled={
                runningChannel === null || !selectedBuild || busy || isRunningBuild || refreshing
              }
              onClick={() => {
                if (!selectedBuild) {
                  return
                }
                if (needsManualInstall) {
                  handleDownloadInstaller(selectedBuild)
                  return
                }
                handleSwitchTo(selectedBuild)
              }}
            >
              {busy ? (
                <Loader2 className="animate-spin" />
              ) : needsManualInstall ? (
                <Download />
              ) : null}
              {needsManualInstall
                ? t(
                    'auto.components.settings.ReleaseChannelSection.downloadInstaller',
                    'Download installer'
                  )
                : isRunningBuild
                  ? t('settings.about.channel.running', 'Running')
                  : t('settings.about.channel.switch', 'Switch')}
            </Button>
          </div>
        </div>
        {errorText ? (
          <p title={errorText} className="mt-2 truncate text-settings-detail text-destructive">
            {errorText}
          </p>
        ) : needsManualInstall && selectedBuild ? (
          <p className="mt-2 text-settings-detail text-muted-foreground">
            {t(
              'auto.components.settings.ReleaseChannelSection.manualInstallHint',
              '{{value0}} builds are unsigned on Windows, so the in-app updater cannot install one over a signed build. Run the downloaded installer once — Windows will warn about an unknown publisher — and every later switch, including back to {{stable}}, works from here.',
              {
                value0: getReleaseChannelLabel(activeChannel, t),
                stable: getReleaseChannelLabel('stable', t)
              }
            )}
          </p>
        ) : selectedBuild && !isRunningBuild && !busy ? (
          <p
            title={unvettedWarning}
            className="mt-2 truncate text-settings-detail text-muted-foreground"
          >
            {unvettedWarning}
          </p>
        ) : null}
      </div>
    </>
  )
}
