const NOT_YET = { ok: false, error: 'Not available yet' }

/**
 * Q-155 launch and allow once stub: fill in here, without touching the router.
 * @param {import('orca/worker').OrcaWorker} orca
 * @param {ReturnType<typeof import('./engine.mjs').createEngineSource>} _engine
 */
export function registerEngineActions(orca, _engine) {
  orca.panels.handle('engine-actions', async () => ({
    launch: false,
    approvalId: null,
    allowOnce: []
  }))
  for (const name of ['engine-launch', 'engine-approve', 'engine-allow-machine']) {
    orca.panels.handle(name, async () => NOT_YET)
  }
}
