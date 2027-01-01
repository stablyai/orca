// A chat refused in a Windows-opened WSL folder runs once its project moves onto a WSL host.

import { wslHostAddProgressMessage } from '@/runtime/hosts/wsl/add-wsl-host-progress-text'
import { useSyncExternalStore } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { useAppStore } from '@/store/index'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import { readWslHostOfferGate } from '@/runtime/hosts/wsl/wsl-host-offer'
import {
  runningWslDistroAsHost,
  runWslDistroAsHost,
  subscribeWslDistroHostRuns
} from '@/runtime/hosts/wsl/wsl-host-offer-actions'
import { addWslHostDistro } from '@/runtime/hosts/wsl/add-wsl-host-distro'
import {
  dismissWslHostSetupFailure,
  toastWslHostSetupFailure
} from '@/runtime/hosts/wsl/wsl-host-setup-failure-actions'
import { wslHostAddRefusalMessage } from '@/runtime/hosts/wsl/wsl-host-failure-text'
import { openWslMoveDialogFor } from '@/components/wsl-move/start-move/wsl-move-entry'
import {
  findWslHostForDistro,
  wslMoveProjectOfWorkspace
} from '@/components/wsl-move/start-move/wsl-move-scope-rows'
import type { WslMoveRowRef } from '#shared/wsl-move/wsl-move-driver-types'
import { wslSetVersion2Command } from '#shared/remote-runtime/wsl-hosts/wsl-host-failure-copy'
import { isWslHostsSettingOn } from '#shared/remote-runtime/wsl-hosts/wsl-hosts-setting'

/** Flat so a shallow-compared selector can return it. */
export type WslHostChatOffer = {
  distro: string
  projectKind: WslMoveRowRef['kind']
  projectId: string
  /** The distro is already a host and the setting is on, so only the move remains. */
  hostReady: boolean
  /** The project is offline here altogether, not just for chats. */
  bridgeOffline?: true
}

type WslHostChatAction = {
  label: string
  primary: true
  disabled: boolean
  onClick: () => void
}

/** This workspace's local WSL project, while this desktop can add WSL hosts; else null. */
type WslHostChatOfferState = Parameters<typeof readWslHostOfferGate>[0] & {
  repos: Parameters<typeof wslMoveProjectOfWorkspace>[0]['repos']
  folderWorkspaces?: Parameters<typeof wslMoveProjectOfWorkspace>[0]['folders']
  runtimeEnvironments: Parameters<typeof findWslHostForDistro>[0]
  wslBridgeOffline?: boolean
}

export function readWslHostChatOffer(
  state: WslHostChatOfferState,
  worktreeId: string | null | undefined
): WslHostChatOffer | null {
  if (!worktreeId || !readWslHostOfferGate(state).gateOpen) {
    return null
  }
  const project = wslMoveProjectOfWorkspace(
    { repos: state.repos, folders: selectFolderWorkspaces(state) ?? [] },
    worktreeId
  )
  if (!project) {
    return null
  }
  return {
    distro: project.distro,
    projectKind: project.ref.kind,
    projectId: project.ref.id,
    ...(state.wslBridgeOffline ? { bridgeOffline: true as const } : {}),
    hostReady:
      isWslHostsSettingOn(state.settings) &&
      findWslHostForDistro(state.runtimeEnvironments, project.distro) !== null
  }
}

/** The offer for a chat whose start the host refused because the workspace runs under WSL. */
export function readWslHostChatOfferForLaunch(
  state: WslHostChatOfferState,
  launch: { lifecycle: string | null; failure?: { hostReason?: string } | null },
  worktreeId: string | null | undefined
): WslHostChatOffer | null {
  return launch.lifecycle === 'failed' && launch.failure?.hostReason === 'wsl'
    ? readWslHostChatOffer(state, worktreeId)
    : null
}

export function wslHostChatOfferText(
  { bridgeOffline, distro }: WslHostChatOffer,
  t: Translate = translate
): string {
  if (bridgeOffline) {
    return t(
      'wslMove.offline.refusal',
      'Projects in {{distro}} opened from Windows are offline. Move them to the {{distro}} host, or remove them from Orca. If {{distro}} uses WSL 1, convert it first: {{command}}',
      { distro, command: wslSetVersion2Command(distro) }
    )
  }
  return t(
    'components.native-chat.explicitChatWslMoveToHost',
    'Chat is not available in a WSL folder opened from Windows. Run the project on a WSL host to chat there, or open the agent in a terminal.'
  )
}

export function isWslHostChatOfferSettingUp(distro: string): boolean {
  return runningWslDistroAsHost(distro) !== undefined
}

/** True while this distro is being set up as a host from any surface. */
export function useWslHostChatOfferSettingUp(distro: string | null | undefined): boolean {
  return useSyncExternalStore(subscribeWslDistroHostRuns, () =>
    distro ? isWslHostChatOfferSettingUp(distro) : false
  )
}

/** Turns the setting on and adds the distro when needed, then opens the move for this project. */
export function wslHostChatOfferAction(
  offer: WslHostChatOffer,
  t: Translate = translate,
  settingUpNow = false
): WslHostChatAction {
  const only: WslMoveRowRef = { kind: offer.projectKind, id: offer.projectId }
  return {
    label: settingUpNow
      ? t('auto.components.sidebar.AddWslHostFormPanel.adding', 'Setting up…')
      : offer.hostReady
        ? t('wslMove.entry.projectMenu', 'Move to {{distro}} host…', { distro: offer.distro })
        : t('components.native-chat.explicitChatWslRunAsHost', 'Run {{distro}} as a host', {
            distro: offer.distro
          }),
    primary: true,
    disabled: settingUpNow,
    onClick: () => void runWslHostChatOffer(offer.hostReady, offer.distro, only)
  }
}

/** Resolves when this click's work is done; a click during a setup joins it and opens nothing. */
async function runWslHostChatOffer(
  hostReady: boolean,
  distro: string,
  only: WslMoveRowRef
): Promise<void> {
  const running = runningWslDistroAsHost(distro)
  if (running) {
    await running.catch(() => undefined)
    return
  }
  // The user's Move in the dialog is what moves the project.
  if (hostReady || (await setUpWslHostForChat(distro))) {
    openWslMoveDialogFor(distro, only)
  }
}

function setUpFailedTitle(distro: string): string {
  return translate('wslMove.bridgePrompt.moveFailed', "Couldn't set up the {{distro}} host.", {
    distro
  })
}

async function setUpWslHostForChat(distro: string): Promise<boolean> {
  const failedKey = `wsl-chat-host-setup-failed:${distro.toLowerCase()}`
  dismissWslHostSetupFailure(failedKey)
  const hint = (): string =>
    translate(
      'auto.components.sidebar.AddWslHostFormPanel.addingHint',
      'Installing and starting the Orca server in the distro. The first time can take a minute.'
    )
  const adding = toast.loading(hint())
  const stopProgress = window.api.runtimeEnvironments?.wslHosts?.onAddProgress?.((progress) => {
    if (progress.distro.toLowerCase() === distro.toLowerCase()) {
      toast.loading(wslHostAddProgressMessage(progress) ?? hint(), { id: adding })
    }
  })
  try {
    const refusal = await runWslDistroAsHost(distro, {
      readWslHostsSetting: () => isWslHostsSettingOn(useAppStore.getState().settings),
      updateSettings: (updates) => useAppStore.getState().updateSettingsOrThrow(updates),
      addWslHost: addWslHostDistro
    })
    if (refusal) {
      toastWslHostSetupFailure(failedKey, setUpFailedTitle(distro), {
        description: wslHostAddRefusalMessage(refusal),
        failure: refusal
      })
      return false
    }
    return true
  } catch (cause) {
    toastWslHostSetupFailure(failedKey, setUpFailedTitle(distro), {
      description: readIpcErrorDetail(cause) ?? String(cause)
    })
    return false
  } finally {
    stopProgress?.()
    toast.dismiss(adding)
  }
}
