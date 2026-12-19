const NOT_YET = { ok: false, error: 'Not available yet' }

/**
 * Q-156 open remote session stub: fill in here, without touching the router.
 * @param {import('orca/worker').OrcaWorker} orca
 * @param {ReturnType<typeof import('./engine.mjs').createEngineSource>} _engine
 */
export function registerEngineSession(orca, _engine) {
  orca.panels.handle('engine-open-session', async () => NOT_YET)
}
