const NOT_YET = { ok: false, error: 'Not available yet' }

/**
 * Q-153 machines screen stub: fill in here, without touching the router.
 * @param {import('orca/worker').OrcaWorker} orca
 * @param {ReturnType<typeof import('./engine.mjs').createEngineSource>} engine
 */
export function registerMachines(orca, engine) {
  orca.panels.handle('machines', async () => ({
    configured: await engine.configured(),
    machines: [],
    error: null
  }))
  orca.panels.handle('machine-run-agents', async () => NOT_YET)
}
