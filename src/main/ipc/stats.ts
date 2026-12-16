import { app, ipcMain } from 'electron'
import type { StatsCollector } from '../stats/collector'

export function registerStatsHandlers(stats: StatsCollector): void {
  ipcMain.handle('stats:geminiUsage', async () => {
    const { getGeminiUsageViaWorker } = await import('../usage/scan-worker/usage-scan-worker-spawn')
    return getGeminiUsageViaWorker(app.getPath('userData'))
  })
  ipcMain.handle('stats:summary', () => {
    return stats.getSummary()
  })
}
