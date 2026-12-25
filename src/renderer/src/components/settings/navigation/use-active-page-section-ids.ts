import { useMemo } from 'react'
import type { SettingsStoreModel } from '../page/use-settings-store-model'
import {
  findSettingsPageRow,
  isNestedSettingsSection,
  type SettingsPageRow
} from './settings-pages'

// A page stacks its sections; search results, nested sections and sub-pages show only the picked one.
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
    isNestedSettingsSection(activeSectionId) ||
    (activeSectionId === 'general' && model.generalSubPage !== null) ||
    (activeSectionId === 'mcp-servers' && model.mcpServerSubPage !== null)
  return useMemo(() => {
    const page = showsSingleSection ? undefined : findSettingsPageRow(pageRows, activeSectionId)
    return page?.members.some((section) => section.id === activeSectionId)
      ? page.members.map((section) => section.id).filter((id) => !isNestedSettingsSection(id))
      : [activeSectionId]
  }, [activeSectionId, pageRows, showsSingleSection])
}
