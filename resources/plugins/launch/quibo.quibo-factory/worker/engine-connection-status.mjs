/**
 * Q-154 connection status item stub: fill in here, without touching the router.
 * @param {import('orca/worker').OrcaWorker} orca
 * @param {ReturnType<typeof import('./engine.mjs').createEngineSource>} _engine
 */
export function startEngineConnectionStatus(orca, _engine) {
  if (orca.host?.has('statusBar.update')) {
    void orca.host
      .call('statusBar.update', { id: 'engine-connection', visible: false })
      .catch(() => {})
  }
}
