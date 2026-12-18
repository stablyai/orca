// Lazy-load offline launch and remote pairing modules so local CLI calls skip those dependencies (#60342).
export const loadWebSocketTransport = async () =>
  await import('./connection/websocket-transport.js')

export const loadOpenLocalOrca = async () =>
  (await import('./app-launch/open-local-orca.js')).openLocalOrca

export const loadResolveRemoteConnection = async () =>
  (await import('./pairing/runtime-remote-pairing.js')).resolveRemoteConnection

export const loadRemoteRuntimeCompatGate = async () =>
  (await import('./connection/remote-runtime-compat-gate.js')).RemoteRuntimeCompatGate

export const loadRecordRuntimeEnvironmentUsage = async () =>
  (await import('../../shared/remote-runtime/host-store/runtime-environment-usage-record.js'))
    .recordRuntimeEnvironmentUsage

export const loadRuntimeClientSubscribe = async () =>
  await import('./connection/runtime-client-subscribe.js')
