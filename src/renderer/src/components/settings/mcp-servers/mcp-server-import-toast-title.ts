import type { Translate } from '@/i18n/use-translate'
import { mcpServerTitle } from './mcp-server-words'

export function mcpServerImportToastTitle(
  t: Translate,
  firstName: string,
  imported: number,
  mode: 'move' | 'copy'
): string {
  if (mode === 'copy') {
    return t('settings.mcpServers.found.copied', 'Copied {{name}} to Topo', {
      name: mcpServerTitle(firstName)
    })
  }
  return imported === 1
    ? t('settings.mcpServers.found.moved', 'Moved {{name}} to Topo', {
        name: mcpServerTitle(firstName)
      })
    : t('settings.mcpServers.found.movedMany', 'Moved {{count}} servers to Topo', {
        count: imported,
        defaultValue_one: 'Moved {{count}} server to Topo'
      })
}
