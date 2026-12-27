import React, { useMemo, useState } from 'react'
import { CopyTextButton } from '@/components/clipboard/CopyTextButton'
import { copyClipboardText } from '@/lib/clipboard/copy-clipboard-text'
import { Info } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { wslSetVersion2Command } from '../../../../shared/remote-runtime/wsl-hosts/wsl-host-failure-copy'
import { isWslHostsSettingOn } from '../../../../shared/remote-runtime/wsl-hosts/wsl-hosts-setting'
import { useWslHostsAcceptNewWork } from '../../runtime/hosts/wsl/use-wsl-hosts-enabled'
import { useWslHostAddProgressText } from '@/runtime/hosts/wsl/use-wsl-host-add-progress-text'
import { moveWslBridgeDistro } from './wsl-bridge-move-distro'
import { refreshWslBridgeDistroRegistry } from './wsl-bridge-distro-registry'
import {
  withWslBridgeRemovalDismissal,
  wslBridgeRemovalNotices,
  type WslBridgeDistroRegistry,
  type WslBridgeRemovalNotice,
  type WslBridgeRemovalNoticeInput
} from './wsl-bridge-removal-notice-eligibility'
import { useWslMoveOrchestratorStatus } from './wsl-move-orchestrator-status'
import { useHoldWslSidebarAsk } from './wsl-sidebar-ask-order'
import { SidebarNoticeCard } from '../sidebar/SidebarNoticeCard'

const EMPTY: readonly string[] = []

function dismiss(key: string): void {
  const { settings, updateSettings } = useAppStore.getState()
  const next = withWslBridgeRemovalDismissal(settings?.wslBridgeRemovalNoticesDismissed, key)
  void updateSettings({ wslBridgeRemovalNoticesDismissed: next })
}

/** One distro's heads-up that a future update removes the old `\\wsl.localhost` bridge. */
export function WslBridgeRemovalNoticeCard({
  notice
}: {
  notice: WslBridgeRemovalNotice
}): React.JSX.Element {
  const t = useTranslate()
  const [busy, setBusy] = useState(false)
  // Setting up a host can take a while: keep the slot so the card isn't swapped out mid-click.
  useHoldWslSidebarAsk('wsl-removal', busy)
  const { distro, projects, cohort } = notice
  const progress = useWslHostAddProgressText(busy ? distro : null)
  const bridgeOffline = useAppStoreKey('wslBridgeOffline')
  const nextStep =
    cohort === 'wsl1'
      ? t(
          'wslMove.removalNotice.wsl1',
          '{{distro}} uses WSL 1, which can’t run an Orca host. Convert it with {{command}}, then move the projects to its host, or remove them from Orca.',
          { distro, command: wslSetVersion2Command(distro) }
        )
      : cohort === 'switch-off'
        ? t(
            'wslMove.removalNotice.switchOff',
            'Turn on WSL hosts, then move them to the {{distro}} host.',
            { distro }
          )
        : t(
            'wslMove.removalNotice.declined',
            'Move them to the {{distro}} host to keep using them in Orca.',
            { distro }
          )
  const act = (): void => {
    if (cohort === 'switch-off') {
      void useAppStore.getState().updateSettings({ experimentalWslHosts: true })
      return
    }
    setBusy(true)
    void moveWslBridgeDistro(distro).finally(() => setBusy(false))
  }
  return (
    <SidebarNoticeCard
      icon={Info}
      label={t('wslMove.removalNotice.label', 'WSL projects opened from Windows in {{distro}}', {
        distro
      })}
      testId="wsl-bridge-removal-notice"
    >
      <p className="text-xs font-semibold leading-snug">
        {projects === 1
          ? t('wslMove.removalNotice.titleOne', '1 project in {{distro}} is opened from Windows', {
              distro
            })
          : t(
              'wslMove.removalNotice.titleMany',
              '{{n}} projects in {{distro}} are opened from Windows',
              { n: projects, distro }
            )}
      </p>
      <p className="text-xs leading-snug text-muted-foreground">
        {bridgeOffline
          ? t(
              'wslMove.offline.noLongerOpens',
              'Orca no longer opens WSL projects from Windows. Your files stay where they are.'
            )
          : t(
              'wslMove.removalNotice.why',
              'A future update stops opening WSL projects from Windows. Your files stay where they are.'
            )}{' '}
        {nextStep}
      </p>
      {progress ? (
        <p className="text-xs leading-snug text-muted-foreground" aria-live="polite">
          {progress}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-1.5">
        {cohort === 'wsl1' ? (
          <CopyTextButton
            variant="default"
            showLabel
            text={wslSetVersion2Command(distro)}
            label={t('wslMove.removalNotice.copyCommand', 'Copy command')}
            writeText={(text) =>
              copyClipboardText({
                text,
                failureMessage: t('browser.grabToast.copyFailed', "Couldn't copy")
              })
            }
          />
        ) : (
          <Button type="button" size="xs" onClick={act} disabled={busy}>
            {cohort === 'switch-off'
              ? t('wslMove.removalNotice.turnOn', 'Turn on WSL hosts')
              : t('wslMove.bridgePrompt.move', 'Move…')}
          </Button>
        )}
        {cohort === 'wsl1' ? (
          <Button
            type="button"
            size="xs"
            variant="outline"
            onClick={() => void refreshWslBridgeDistroRegistry({ fresh: true })}
          >
            {t('wslMove.removalNotice.checkAgain', 'Check again')}
          </Button>
        ) : null}
        <Button
          type="button"
          size="xs"
          variant="ghost"
          disabled={busy}
          onClick={() => dismiss(notice.key)}
        >
          {t('wslMove.removalNotice.dismiss', 'Dismiss')}
        </Button>
      </div>
    </SidebarNoticeCard>
  )
}

/** Distros whose bridge projects the removal would strand, by `wslBridgeRemovalNotices`. */
export function useWslBridgeRemovalNotices(
  distroProjects: WslBridgeRemovalNoticeInput['distroProjects'],
  registry: WslBridgeDistroRegistry
): WslBridgeRemovalNotice[] {
  const settingOn = useAppStoreKey('settings', (settings) => isWslHostsSettingOn(settings))
  const acceptsNewWork = useWslHostsAcceptNewWork()
  const bridgeOffline = useAppStoreKey('wslBridgeOffline')
  const dismissed = useAppStoreKey(
    'settings',
    (settings) => settings?.wslBridgeRemovalNoticesDismissed ?? EMPTY
  )
  const records = useWslMoveOrchestratorStatus((s) => s.records)
  const recordsLoaded = useWslMoveOrchestratorStatus((s) => s.choicesLoaded)
  return useMemo(
    () =>
      wslBridgeRemovalNotices({
        distroProjects,
        settingOn,
        bridgeOffline,
        acceptsNewWork,
        records,
        recordsLoaded,
        registry,
        dismissed
      }),
    [
      distroProjects,
      settingOn,
      bridgeOffline,
      acceptsNewWork,
      records,
      recordsLoaded,
      registry,
      dismissed
    ]
  )
}
