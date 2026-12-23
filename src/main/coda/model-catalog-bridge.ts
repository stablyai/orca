import { ipcMain } from 'electron'
import { readCodaModelCatalog } from '../../shared/agent-session/options/model-catalog/coda-model-catalog-reader'

/**
 * The sandboxed renderer cannot read ~/.coda/catalog directly (no fs bridge for it), so the
 * picker asks the main process, which owns the local coda home. Remote hosts are not served
 * here: the catalog is the local CLI's own account inventory.
 */
export function registerCodaModelCatalogHandler(): void {
  ipcMain.handle('coda:readModelCatalog', () => readCodaModelCatalog())
}
