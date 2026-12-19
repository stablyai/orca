/**
 * Q-152 machine labels stub: fill in here, without touching the router.
 * @param {import('orca/worker').OrcaWorker} orca
 * @param {ReturnType<typeof import('./engine.mjs').createEngineSource>} _engine
 */
export function registerMachineLabels(orca, _engine) {
  orca.panels.handle('machine-labels', async () => ({ labels: {} }))
}
