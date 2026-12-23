import { app, ipcMain } from 'electron'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'

export function registerTeamClient() {
  const client = process.env.ORCA_TEAM_URL ? import('./client') : null
  ipcMain.handle('team:config', async () => (client ? (await client).readClientConfig() : null))
  ipcMain.handle('team:request', async (_event, operation: unknown, input: unknown) => {
    if (!client) {
      throw new Error('TEAM_NOT_CONFIGURED')
    }
    const { callTeam, readClientConfig } = await client
    const config = readClientConfig()
    if (!config) {
      throw new Error('TEAM_NOT_CONFIGURED')
    }
    return callTeam(config, operation, input)
  })
}

export function startTeamRunner(runtime: OrcaRuntimeService) {
  if (!process.env.ORCA_TEAM_HOST_ID || !process.env.ORCA_TEAM_BOT_IDS) {
    return
  }
  const controller = new AbortController()
  app.once('will-quit', () => controller.abort())
  void import('./runner')
    .then((module) => module.runTeamHost(runtime, app.getPath('userData'), controller.signal))
    .catch(() => console.warn('[team] runner stopped, check host configuration'))
}
