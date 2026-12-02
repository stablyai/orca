import { create } from 'zustand'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import { canConnectSshStatus } from '@/ssh/ssh-connection-recoverability'
import { syncSshConfigTargetsPassively } from '@/runtime/hosts/ssh/ssh-config-passive-sync'
import { parseSshConnectLink } from '../../../../shared/remote-runtime/ssh/ssh-connect-link'
import { normalizeSshConfigAlias } from '../../../../shared/remote-runtime/ssh/ssh-config-alias'
import type { SshTarget } from '../../../../shared/remote-runtime/ssh/ssh-types'
import { findSshLinkedFolderProject } from './ssh-connect-link-folder-project'
import { revealSshLinkedFolderProject } from './ssh-connect-link-folder-open'

/** A linked host waiting for the user's yes; nothing connects or adds a project before it. */
export type SshConnectLinkRequest = {
  alias: string
  targetId: string
  endpoint: string
  /** False when the host is up already and only the folder is new to it. */
  connect: boolean
  /** The folder to open on the host once it is connected. */
  path?: string
}

export const useSshConnectLinkStore = create<{ request: SshConnectLinkRequest | null }>()(() => ({
  request: null
}))

function findTargetByAlias(targets: readonly SshTarget[], alias: string): SshTarget | undefined {
  const normalized = normalizeSshConfigAlias(alias)
  return targets.find(
    (target) => normalizeSshConfigAlias(target.configHost ?? target.label) === normalized
  )
}

function openSshSettings(): void {
  const store = useAppStore.getState()
  store.openSettingsTarget({ pane: 'ssh', repoId: null })
  store.openSettingsPage()
}

/** An `orca://ssh/connect?alias=…[&path=…]` link: asks before it connects or adds; only opens a known project unasked. */
export function openSshConnectLink(raw: string): void {
  void requestSshConnect(raw).catch((error: unknown) =>
    console.error('Failed to open the SSH link:', error)
  )
}

async function requestSshConnect(raw: string): Promise<void> {
  const link = parseSshConnectLink(raw)
  if (!link) {
    toast.error(translate('sshConnectLink.invalid', 'That SSH link isn’t valid.'), {
      id: 'ssh-connect-link-invalid'
    })
    return
  }
  let target = findTargetByAlias(await window.api.ssh.listTargets(), link.alias)
  if (!target) {
    // The app that wrote this host opens the link right after; a deleted host stays deleted.
    await syncSshConfigTargetsPassively({ fresh: true })
    target = findTargetByAlias(await window.api.ssh.listTargets(), link.alias)
  }
  if (!target) {
    toast.error(
      translate('sshConnectLink.notFound', 'No SSH host named {{alias}}', { alias: link.alias }),
      {
        id: 'ssh-connect-link-not-found',
        description: translate(
          'sshConnectLink.notFoundDetail',
          'It isn’t in ~/.ssh/config, or it was removed from Orca. Removed hosts can be restored in SSH settings.'
        ),
        action: {
          label: translate('sshConnectLink.openSettings', 'Open SSH settings'),
          onClick: openSshSettings
        }
      }
    )
    return
  }
  const store = useAppStore.getState()
  const state = store.sshConnectionStates.get(target.id)
  if (link.path) {
    // Like a link to a known plugin catalog: going back to a project needs no new trust.
    const known = findSshLinkedFolderProject({ path: link.path, state, repos: store.repos })
    if (known) {
      await revealSshLinkedFolderProject(known.repo, known.environmentId)
      return
    }
  } else if (state?.status && !canConnectSshStatus(state.status)) {
    // Connected or connecting already: nothing new to trust.
    return
  }
  const connect = !state?.status || canConnectSshStatus(state.status)
  // Show where connect goes: config hosts follow `ssh -G`, manual ones keep their saved address.
  const resolved =
    target.source === 'manual'
      ? null
      : await window.api.ssh.resolveConfigHost({ alias: link.alias }).catch(() => null)
  const endpoint = resolved
    ? `${resolved.hostname}:${resolved.port}`
    : `${target.host}:${target.port}`
  const current = useSshConnectLinkStore.getState().request
  if (current?.targetId !== target.id || current.path !== link.path) {
    useSshConnectLinkStore.setState({
      request: {
        alias: link.alias,
        targetId: target.id,
        endpoint,
        connect,
        ...(link.path ? { path: link.path } : {})
      }
    })
  }
}

export function closeSshConnectLink(request: SshConnectLinkRequest): void {
  if (useSshConnectLinkStore.getState().request === request) {
    useSshConnectLinkStore.setState({ request: null })
  }
}
