import type {
  SshTargetCreateInput,
  SshTargetUpdateInput
} from '../../../../../../shared/remote-runtime/ssh/ssh-types'
import {
  parseSshHostInput,
  getDefaultSshTargetLabel,
  getSshTargetDraftConnectionFields,
  type EditingTarget
} from '../../../ssh-host-form/ssh-target-draft'
import { translate } from '../../../../i18n/i18n'

export type SshTargetSavePayload = {
  target: SshTargetCreateInput
  updates: SshTargetUpdateInput
}

type SshTargetSavePayloadResult =
  | { ok: true; payload: SshTargetSavePayload }
  | { ok: false; field: 'host' | 'port'; error: string }

export function buildSshTargetSavePayload(
  form: EditingTarget,
  openedForm?: EditingTarget
): SshTargetSavePayloadResult {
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

  const identityFile = form.identityFile.trim() || undefined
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
    allowRemoteCliControl: form.allowRemoteCliControl
  }

  const { port: _port, gssapiAuthentication, ...otherFields } = target
  const portEdited = !openedForm || port !== getSshTargetDraftConnectionFields(openedForm).port
  const gssapiEdited = form.gssapiAuthentication !== openedForm?.gssapiAuthentication

  return {
    ok: true,
    payload: {
      target,
      updates: {
        ...otherFields,
        // A config sync can change these settings while the form is open.
        ...(portEdited ? { port } : {}),
        ...(gssapiEdited ? { gssapiAuthentication } : {}),
        // Partial updates need explicit undefined to clear fields inherited from SSH config.
        identityFile,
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
