import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import type {
  ExecutionHostHealth,
  ExecutionHostVmState
} from '../../../../../shared/execution-host/execution-host-health'
import type { RuntimeHostBlockedReason } from '../../../../../shared/remote-runtime/host-status/runtime-host-status'
import {
  OLDEST_ACCEPTED_SERVER,
  type RuntimeCompatVerdict
} from '../../../../../shared/remote-runtime/protocol/protocol-compat'

export function getExecutionHostHealthLabel(
  health: ExecutionHostHealth,
  blockedReason?: RuntimeHostBlockedReason,
  t: Translate = translate,
  vmState?: ExecutionHostVmState
): string {
  switch (health) {
    case 'local':
      return t('runtime.health.local', 'Local')
    case 'available':
      return t('runtime.health.available', 'Connected')
    case 'connecting':
      return t('runtime.health.connecting', 'Connecting')
    case 'disconnected':
      return t('runtime.health.disconnected', 'Disconnected')
    case 'error':
      return vmState === 'resume_failed'
        ? t('runtime.health.resumeFailed', 'Resume failed')
        : vmState === 'provision_failed'
          ? t('runtime.health.setupFailed', 'Setup failed')
          : t('runtime.health.error', 'Needs attention')
    case 'provisioning':
      return t('runtime.health.provisioning', 'Provisioning')
    case 'suspended':
      // Without a VM, only a WSL host its paired machine stopped idle is suspended: it sleeps.
      return vmState
        ? t('runtime.health.suspended', 'Suspended')
        : t('runtime.health.asleep', 'Asleep')
    case 'waking':
      return t('runtime.health.waking', 'Waking')
    case 'blocked':
      return blockedReason === 'access-revoked'
        ? t('runtime.health.repair', 'Re-pair needed')
        : blockedReason === 'server-replaced'
          ? t('runtime.health.serverReplaced', 'Different server')
          : t('runtime.health.update', 'Update needed')
  }
}

export function describeRuntimeCompatBlock(
  verdict: RuntimeCompatVerdict,
  t: Translate,
  host: string
): string {
  if (verdict.kind === 'ok') {
    return t('runtime.compat.compatible', 'Runtime client and server are compatible.')
  }
  if (verdict.reason === 'client-too-old') {
    return t(
      'runtime.compat.clientTooOld',
      'This Orca client is too old for the selected server. Update Orca on this machine. Client protocol {{clientProtocol}}, server requires client protocol {{requiredProtocol}}.',
      {
        clientProtocol: verdict.clientProtocolVersion,
        requiredProtocol: verdict.requiredClientProtocolVersion
      }
    )
  }
  return describeServerTooOld(host, t, verdict.updatableFromHere)
}

export function describeServerTooOld(
  host: string,
  t: Translate = translate,
  updatableFromHere = false
): string {
  if (updatableFromHere) {
    return t(
      'runtime.compat.serverTooOldOpenUpdates',
      'This app needs Orca {{version}} or newer on {{host}}. Open Updates in the status bar to update it or see how. Until then, anything running there keeps running.',
      { host, version: OLDEST_ACCEPTED_SERVER }
    )
  }
  return t(
    'runtime.compat.serverTooOld',
    'This app needs Orca {{version}} or newer on {{host}}. On that computer, open orca.dev/download, install Orca over the old version and restart it. Until then, anything running there keeps running.',
    { host, version: OLDEST_ACCEPTED_SERVER }
  )
}
