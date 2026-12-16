import { useMemo } from 'react'
import type { SettingsStoreModel } from '../page/use-settings-store-model'
import { findSettingsPageRow, type SettingsPageRow } from './settings-pages'

// A page stacks all its sections; search results and sub-pages still show only the picked one.
export function useActivePageSectionIds(
  model: Pick<
    SettingsStoreModel,
    'activeSectionId' | 'generalSubPage' | 'mcpServerSubPage' | 'settingsSearchQuery'
  >,
  pageRows: readonly SettingsPageRow[]
): readonly string[] {
  const { activeSectionId } = model
  const showsSingleSection =
    model.settingsSearchQuery.trim() !== '' ||
    (activeSectionId === 'general' && model.generalSubPage !== null) ||
    (activeSectionId === 'mcp-servers' && model.mcpServerSubPage !== null)
  return useMemo(() => {
    const page = showsSingleSection ? undefined : findSettingsPageRow(pageRows, activeSectionId)
    return page?.members.some((section) => section.id === activeSectionId)
      ? page.members.map((section) => section.id)
      : [activeSectionId]
  }, [activeSectionId, pageRows, showsSingleSection])
}
