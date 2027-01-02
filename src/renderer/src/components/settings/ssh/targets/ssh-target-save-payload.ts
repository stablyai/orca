import type {
  SshTargetCreateInput,
  SshTargetUpdateInput
} from '#shared/remote-runtime/ssh/ssh-types'
import {
  parseSshHostInput,
  getDefaultSshTargetLabel,
  getSshTargetDraftConnectionFields,
  getSshTargetDraftIdentityFile,
  isSshTargetConnectionDirty,
  type EditingTarget
} from '../../../ssh-host-form/ssh-target-draft'
import { readPastedSshCommand } from '../../../ssh-host-form/pasted-ssh-command'
import { translate } from '../../../../i18n/i18n'

export type SshTargetSavePayload = {
  target: SshTargetCreateInput
  updates: SshTargetUpdateInput
}

type SshTargetSavePayloadResult =
  | { ok: true; payload: SshTargetSavePayload }
  | { ok: false; field: 'host' | 'port'; error: string }

export function buildSshTargetSavePayload(
  draft: EditingTarget,
  openedForm?: EditingTarget
): SshTargetSavePayloadResult {
  const form = readPastedSshCommand(draft)
  const { host, configHost, username, port } = getSshTargetDraftConnectionFields(form)
  if (!host) {
    return {
      ok: false,
      field: 'host',
      error: translate(
        'auto.components.settings.SshPane.0e5aa04161',
        'Host or SSH config alias is required'
      )
    }
  }

  if (Number.isNaN(port) || port < 1 || port > 65535) {
    return {
      ok: false,
      field: parseSshHostInput(form.host)?.invalidPort ? 'host' : 'port',
      error: translate(
        'auto.components.settings.SshPane.4db9afce1c',
        'Port must be between 1 and 65535'
      )
    }
  }

  const identityFile = getSshTargetDraftIdentityFile(form)
  const proxyCommand = form.proxyCommand.trim() || undefined
  const jumpHost = form.jumpHost.trim() || undefined
  const systemSshConnectionReuse = form.systemSshConnectionReuse ? undefined : false
  const systemSshProxyConnectionReuse = form.systemSshProxyConnectionReuse ? true : undefined
  const reconnectOnLaunch = form.reconnectOnLaunch ? undefined : false

  const target: SshTargetCreateInput = {
    label: form.label.trim() || getDefaultSshTargetLabel({ host, configHost, username, port }),
    configHost,
    host,
    port,
    username,
    ...(form.gssapiAuthentication ? { gssapiAuthentication: true } : {}),
    ...(identityFile ? { identityFile } : {}),
    ...(proxyCommand ? { proxyCommand } : {}),
    ...(jumpHost ? { jumpHost } : {}),
    ...(systemSshConnectionReuse === false ? { systemSshConnectionReuse } : {}),
    ...(systemSshProxyConnectionReuse ? { systemSshProxyConnectionReuse } : {}),
    ...(reconnectOnLaunch === false ? { reconnectOnLaunch } : {}),
    // Send explicit true/false because older servers interpret absence as disabled.
    allowRemoteCliControl: form.allowRemoteCliControl,
    ...(form.relayToPairedClients ? {} : { relayToPairedClients: false })
  }

  // A config refresh can replace the entire connection while a label edit is open.
  if (openedForm && !isSshTargetConnectionDirty(form, openedForm)) {
    const updates: SshTargetUpdateInput = { source: 'manual' }
    if (form.label !== openedForm.label) {
      updates.label = target.label
    }
    if (form.reconnectOnLaunch !== openedForm.reconnectOnLaunch) {
      updates.reconnectOnLaunch = reconnectOnLaunch
    }
    if (form.allowRemoteCliControl !== openedForm.allowRemoteCliControl) {
      updates.allowRemoteCliControl = form.allowRemoteCliControl
    }
    // A host saved with Explorer's quotes around its key path loses them when it is saved again.
    if (identityFile !== (openedForm.identityFile || undefined)) {
      updates.identityFile = identityFile
    }
    if (form.relayToPairedClients !== openedForm.relayToPairedClients) {
      updates.relayToPairedClients = form.relayToPairedClients
    }
    return { ok: true, payload: { target, updates } }
  }

  const { port: _port, ...updatesWithoutPort } = target
  const portEdited = !openedForm || port !== getSshTargetDraftConnectionFields(openedForm).port

  return {
    ok: true,
    payload: {
      target,
      updates: {
        ...updatesWithoutPort,
        relayToPairedClients: form.relayToPairedClients,
        // A config sync can change the saved port while the form is open.
        ...(portEdited ? { port } : {}),
        // Partial updates need explicit undefined to clear fields inherited from SSH config.
        identityFile,
        gssapiAuthentication: form.gssapiAuthentication || undefined,
        proxyCommand,
        jumpHost,
        systemSshConnectionReuse,
        systemSshProxyConnectionReuse,
        reconnectOnLaunch,
        source: 'manual'
      }
    }
  }
}
