import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import {
  parseSshHostInput,
  getDefaultSshTargetLabel,
  getEditingTargetFromSshConfigHost,
  getSshTargetDraftConnectionFields,
  getSshTargetDraftIdentityFile,
  hasAdvancedConnectionValues,
  type EditingTarget
} from '../../../ssh-host-form/ssh-target-draft'
import { readPastedSshCommand } from '../../../ssh-host-form/pasted-ssh-command'
import { formatSshErrorOrFallback } from '../../../settings/ssh/targets/ssh-user-facing-error'
import {
  SSH_CONFIG_HOST_RESULT_LIMIT,
  type SshConfigHostSummary,
  type SshConfigHostListArgs,
  type SshConfigHostListResult,
  type SshConfigHostResolution,
  type SshRepoReadoption,
  type SshTarget,
  type SshTargetAddResult,
  type SshTargetCreateInput
} from '#shared/remote-runtime/ssh/ssh-types'

import { isDuplicateSshTarget, type SshTargetIdentity } from './ssh-target-duplicate'

type SshApi = {
  listTargets: () => Promise<SshTarget[]>
  addTarget: (args: { target: SshTargetCreateInput }) => Promise<SshTargetAddResult>
  listConfigHosts: (args?: SshConfigHostListArgs) => Promise<SshConfigHostListResult>
  resolveConfigHost: (args: { alias: string }) => Promise<SshConfigHostResolution | null>
  importConfig: (args?: { reAdopt?: boolean }) => Promise<{
    targets: SshTarget[]
    repoReadoptions: SshRepoReadoption[]
  }>
}

export type SshFieldError = { field: 'host' | 'port'; message: string }

/** `ssh` is this client's own API or a paired server's (whose hosts never touch local metadata). */
export async function saveNewSshHostFromForm<T extends SshTargetIdentity>({
  form: draft,
  ssh,
  recordSshRepoReadoptions,
  setSshTargetsMetadata,
  recordFeatureInteraction
}: {
  form: EditingTarget
  ssh: {
    listTargets: () => Promise<T[]>
    addTarget: (args: {
      target: SshTargetCreateInput
    }) => Promise<{ repoReadoptions: SshRepoReadoption[] }>
  }
  recordSshRepoReadoptions: (readoptions: readonly SshRepoReadoption[]) => void
  setSshTargetsMetadata: (targets: T[]) => void
  recordFeatureInteraction: (feature: 'ssh') => void
}): Promise<'saved' | SshFieldError | 'failed'> {
  const form = readPastedSshCommand(draft)
  const { host, configHost, username, port } = getSshTargetDraftConnectionFields(form)
  if (!host) {
    return {
      field: 'host',
      message: translate(
        'auto.components.sidebar.AddRemoteHostDialog.sshHostRequired',
        'Host or SSH config alias is required.'
      )
    }
  }
  if (Number.isNaN(port) || port < 1 || port > 65535) {
    return {
      field: parseSshHostInput(form.host)?.invalidPort ? 'host' : 'port',
      message: translate(
        'auto.components.sidebar.AddRemoteHostDialog.sshPortInvalid',
        'Port must be between 1 and 65535.'
      )
    }
  }
  const identityFile = getSshTargetDraftIdentityFile(form)
  const proxyCommand = form.proxyCommand.trim() || undefined
  const jumpHost = form.jumpHost.trim() || undefined
  const systemSshConnectionReuse = form.systemSshConnectionReuse ? undefined : false
  const systemSshProxyConnectionReuse = form.systemSshProxyConnectionReuse ? true : undefined
  const hostChangedFromConfig =
    form.configHostname !== undefined && host !== parseSshHostInput(form.configHostname)?.host
  const target: SshTargetCreateInput = {
    label: form.label.trim() || getDefaultSshTargetLabel({ host, configHost, username, port }),
    configHost,
    host,
    ...(hostChangedFromConfig ? { hostPinned: true } : {}),
    port,
    username,
    ...(form.gssapiAuthentication ? { gssapiAuthentication: true } : {}),
    ...(identityFile ? { identityFile } : {}),
    ...(proxyCommand ? { proxyCommand } : {}),
    ...(jumpHost ? { jumpHost } : {}),
    ...(systemSshConnectionReuse === false ? { systemSshConnectionReuse } : {}),
    ...(systemSshProxyConnectionReuse ? { systemSshProxyConnectionReuse } : {}),
    // Send true/false explicitly because older servers interpret absence as disabled.
    allowRemoteCliControl: form.allowRemoteCliControl,
    ...(form.relayToPairedClients ? {} : { relayToPairedClients: false })
  }

  try {
    if (isDuplicateSshTarget(await ssh.listTargets(), target)) {
      return {
        field: 'host',
        message: translate(
          'auto.components.sidebar.AddRemoteHostDialog.sshAlreadyExists',
          'That SSH host is already in Orca.'
        )
      }
    }

    const result = await ssh.addTarget({ target })
    recordSshRepoReadoptions(result.repoReadoptions)
    setSshTargetsMetadata(await ssh.listTargets())
    recordFeatureInteraction('ssh')
    toast.success(
      translate('auto.components.sidebar.AddRemoteHostDialog.sshSaved', 'SSH host added.')
    )
    return 'saved'
  } catch (error) {
    toast.error(
      formatSshErrorOrFallback(
        error,
        translate(
          'auto.components.sidebar.AddRemoteHostDialog.sshSaveFailed',
          'Failed to add SSH host.'
        )
      )
    )
    return 'failed'
  }
}

export async function prefillFormFromSshConfigHost(
  host: SshConfigHostSummary,
  ssh: Pick<SshApi, 'resolveConfigHost'>
): Promise<{
  form: EditingTarget
  preferAdvancedOpen: boolean
} | null> {
  if (typeof ssh.resolveConfigHost !== 'function') {
    throw new Error(
      translate(
        'auto.components.sidebar.AddRemoteHostDialog.sshConfigPickerRestartRequired',
        'Restart Orca to finish applying the SSH config picker update.'
      )
    )
  }
  const resolved = await ssh.resolveConfigHost({ alias: host.alias })
  if (!resolved) {
    return null
  }
  const form = getEditingTargetFromSshConfigHost(resolved)
  return {
    form,
    preferAdvancedOpen: hasAdvancedConnectionValues(form)
  }
}

export async function addAllSshConfigHostsToOrca({
  ssh,
  recordSshRepoReadoptions,
  setSshTargetsMetadata,
  recordFeatureInteraction
}: {
  ssh: SshApi
  recordSshRepoReadoptions: (readoptions: readonly SshRepoReadoption[]) => void
  setSshTargetsMetadata: (targets: SshTarget[]) => void
  recordFeatureInteraction: (feature: 'ssh') => void
}): Promise<{ kind: 'added'; count: number } | { kind: 'already-synced' } | { kind: 'failed' }> {
  try {
    // Import only newly counted hosts; re-adopting deleted aliases remains an explicit Settings action.
    const result = await ssh.importConfig()
    recordSshRepoReadoptions(result.repoReadoptions)
    setSshTargetsMetadata(await ssh.listTargets())
    recordFeatureInteraction('ssh')
    if (result.targets.length === 0) {
      toast(
        translate(
          'auto.components.sidebar.AddRemoteHostDialog.sshImportAlreadySynced',
          '~/.ssh/config already in sync.'
        )
      )
      return { kind: 'already-synced' }
    }
    toast.success(
      translate(
        'auto.components.sidebar.AddRemoteHostDialog.sshImportSynced',
        'Added {{count}} hosts to Orca.',
        { count: result.targets.length, defaultValue_one: 'Added {{count}} host to Orca.' }
      )
    )
    return { kind: 'added', count: result.targets.length }
  } catch (error) {
    toast.error(
      formatSshErrorOrFallback(
        error,
        translate(
          'auto.components.sidebar.AddRemoteHostDialog.sshImportFailed',
          'Failed to import SSH config.'
        )
      )
    )
    return { kind: 'failed' }
  }
}

export async function loadSshConfigHostsForPicker(
  ssh: SshApi,
  args?: SshConfigHostListArgs
): Promise<{ ok: true; result: SshConfigHostListResult } | { ok: false; error: string }> {
  try {
    const listed: unknown = await ssh.listConfigHosts(args)
    const result = normalizeSshConfigHostListResult(listed)
    if (!result) {
      throw new Error(
        translate(
          'auto.components.sidebar.AddRemoteHostDialog.sshConfigPickerInvalidResponse',
          'Invalid SSH config host response'
        )
      )
    }
    return { ok: true, result }
  } catch (error) {
    return {
      ok: false,
      error: formatSshErrorOrFallback(
        error,
        translate(
          'auto.components.sidebar.AddRemoteHostDialog.sshConfigPickerLoadFailed',
          'Failed to read ~/.ssh/config.'
        )
      )
    }
  }
}

function normalizeSshConfigHostListResult(value: unknown): SshConfigHostListResult | null {
  // Why: a renderer hot reload can briefly outlive the preload that returned the legacy array.
  if (Array.isArray(value)) {
    const hosts = value.slice(0, SSH_CONFIG_HOST_RESULT_LIMIT) as SshConfigHostSummary[]
    return {
      hosts,
      totalHostCount: value.length,
      newHostCount: value.filter(
        (host): host is SshConfigHostSummary =>
          typeof host === 'object' && host !== null && host.alreadyInOrca === false
      ).length,
      matchCount: value.length,
      hasMore: value.length > hosts.length
    }
  }
  if (!value || typeof value !== 'object') {
    return null
  }
  const result = value as Partial<SshConfigHostListResult>
  return Array.isArray(result.hosts) &&
    typeof result.totalHostCount === 'number' &&
    typeof result.newHostCount === 'number' &&
    typeof result.matchCount === 'number' &&
    typeof result.hasMore === 'boolean'
    ? (result as SshConfigHostListResult)
    : null
}
