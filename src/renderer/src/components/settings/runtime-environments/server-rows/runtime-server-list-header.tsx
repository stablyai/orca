import { useRef } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store/index'
import { useRemoteServerUpdateActionable } from '@/runtime/hosts/updates/use-remote-server-update-actionable'
import { LoadingSpinner } from '../../../ui/LoadingSpinner'
import { Button } from '../../../ui/button'
import { RuntimeAddServerMenu } from '../runtime-add-server-menu'
import { useRuntimeServersPage } from '../runtime-servers-page-context'
import { openRemoteServerUpdateDialog } from '../updates/RemoteServerUpdateDialog'

/** The Servers caption: update status beside the label, Add server on the row's right edge. */
export function RuntimeServerListHeader(): React.JSX.Element {
  const t = useTranslate()
  const remoteServerUpdates = useAppStore((state) => state.remoteServerUpdates)
  const actionable = useRemoteServerUpdateActionable()
  const running = useAppStore((state) => state.remoteServerUpdatesRunning)
  const { addButtonRef } = useRuntimeServersPage()
  const updateButtonRef = useRef<HTMLButtonElement>(null)
  const openUpdates = (): void =>
    openRemoteServerUpdateDialog(() => updateButtonRef.current ?? addButtonRef.current)
  let availableCount = 0
  for (const entry of remoteServerUpdates.values()) {
    if (entry.phase === 'available' && actionable(entry)) {
      availableCount += 1
    }
  }

  return (
    <div
      data-settings-section="remote-server-updates"
      className="flex min-h-6 scroll-mt-8 items-center justify-between gap-2 border-x border-transparent px-4"
    >
      <div
        aria-live="polite"
        className="flex min-w-0 items-center gap-1 text-xs text-muted-foreground"
      >
        <span className="shrink-0 font-medium">
          {t('auto.components.settings.serverList.serversCaption', 'Servers')}
        </span>
        {running ? (
          <>
            <span aria-hidden>·</span>
            <Button
              ref={updateButtonRef}
              type="button"
              variant="link-muted"
              size="inlineText"
              aria-haspopup="dialog"
              aria-label={t(
                'auto.components.status.bar.RemoteServerUpdateStatusSegment.updatingTooltip',
                'Remote Orca Server updates are in progress'
              )}
              onClick={openUpdates}
            >
              <LoadingSpinner className="size-3" />
              {t('auto.components.settings.RuntimeEnvironmentsPane.updatingServers', 'Updating…')}
            </Button>
          </>
        ) : availableCount > 0 ? (
          <>
            {/* The narrowest sections drop the count; each outdated row still shows its new version. */}
            <span aria-hidden className="@max-[17rem]/settings-section:hidden">
              ·
            </span>
            <span className="min-w-0 truncate @max-[17rem]/settings-section:hidden">
              {t('auto.components.settings.serverList.updatesCount', '{{count}} updates', {
                count: availableCount,
                defaultValue_one: '{{count}} update'
              })}
            </span>
            <span aria-hidden>·</span>
            <Button
              ref={updateButtonRef}
              type="button"
              variant="link-quiet"
              size="inlineText"
              aria-haspopup="dialog"
              className="shrink-0"
              onClick={openUpdates}
            >
              {availableCount === 1
                ? t('auto.components.settings.RuntimeEnvironmentsPane.updateServer', 'Update')
                : t('auto.components.settings.serverList.updateAll', 'Update all')}
            </Button>
          </>
        ) : null}
      </div>
      <RuntimeAddServerMenu />
    </div>
  )
}
