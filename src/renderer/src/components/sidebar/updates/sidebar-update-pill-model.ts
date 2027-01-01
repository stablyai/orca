import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import type { AppState } from '@/store/types'
import { isUpdateCardVisible } from '@/components/maintenance/update-card/update-card-visibility'
import type { UpdateStatus } from '#shared/updater/update-status-types'

export type PillState = Pick<
  AppState,
  'updateStatus' | 'dismissedUpdateVersion' | 'updateUserInitiatedCycle' | 'updateCardCollapsed'
>
type PillOpts = { isWeb?: boolean; t?: Translate }

const appVerOf = (s: UpdateStatus): string | null =>
  s.state === 'error' && s.recovery?.kind === 'linux-package-install'
    ? s.recovery.version
    : 'version' in s && s.version
      ? s.version
      : null

/** Desktop status classifier; ignores download `percent` ticks. */
export function classifyAppKind(st: PillState, isWeb: boolean) {
  const { updateStatus: s, dismissedUpdateVersion: dv, updateUserInitiatedCycle: cyc } = st
  if (isWeb) {
    return null
  }
  const ver = appVerOf(s)
  // The corner card already shows this update.
  if (
    isUpdateCardVisible({
      status: s,
      dismissedVersion: dv,
      cachedVersion: ver,
      updateUserInitiatedCycle: cyc,
      collapsed: st.updateCardCollapsed
    })
  ) {
    return null
  }
  const req = Boolean(s.requiredByTeam || s.requiredByOrca)
  const hide = !req && ver !== null && dv === ver && !cyc
  if (s.state === 'available') {
    return s.automaticDownload || hide
      ? null
      : s.externallyManaged
        ? ('avail-man' as const)
        : ('avail' as const)
  }
  if (s.state !== 'error' || s.messageCode === 'releaseNotReady') {
    return null
  }
  if (s.installBlock) {
    return hide ? null : ('wait' as const)
  }
  if ((s.installOnQuit && s.version) || s.recovery?.kind === 'linux-package-install') {
    return hide ? null : ('ready-man' as const)
  }
  return null
}

export function deriveSidebarUpdatePillView(st: PillState, o: PillOpts = {}) {
  const { updateStatus: s } = st
  const { isWeb = isPairedWebClientWindow(), t = translate } = o
  const appKind = classifyAppKind(st, isWeb)
  if (!appKind) {
    return null
  }
  const appVer = appVerOf(s)
  const dismissAppVer = !s.requiredByTeam && !s.requiredByOrca ? appVer : null

  const phase = 'offer' as const
  let label = ''
  let title: string | undefined
  let ak: 'update' | null = null

  if (appKind === 'ready-man') {
    label = t('sidebarPill.ready', 'Orca ready')
    title = appVer ? t('sidebarPill.readyTitle', 'Orca v{{v}} ready', { v: appVer }) : undefined
  } else {
    label =
      appKind === 'wait'
        ? t('updates.installBlock.waitingLabel', 'Update waiting')
        : t('sidebarPill.avail', 'Orca update')
    ak = appKind === 'avail' ? 'update' : null
  }

  const action = ak ? { kind: ak, label: t('agentCliUpdate.update', 'Update') } : null
  const canDismiss = Boolean(dismissAppVer)
  return {
    phase,
    label,
    title,
    action,
    appKind,
    appVer,
    dismissAppVer,
    canDismiss
  }
}
