import { useState } from 'react'
import { useAppStore } from '../../../store/index'
import type { SettingsNavigationTarget } from '../navigation/settings-navigation-types'
import { readRecentSettingsVisit, type SettingsVisitPosition } from './settings-visit-memory'

/** Explicit navigation starts a new location; a plain reopen may resume the recent visit. */
export function useSettingsVisitState(target: SettingsNavigationTarget | null) {
  const [returnPosition] = useState(() => (target ? null : readRecentSettingsVisit()))
  const [activeSectionId, setActiveSectionId] = useState(() =>
    target ? 'general' : (returnPosition?.sectionId ?? useAppStore.getState().lastSettingsSectionId)
  )
  const [generalSubPage, setGeneralSubPage] = useState<SettingsVisitPosition['generalSubPage']>(
    returnPosition?.generalSubPage ?? null
  )
  const [mcpServerSubPage, setMcpServerSubPage] = useState<
    SettingsVisitPosition['mcpServerSubPage']
  >(returnPosition?.mcpServerSubPage ?? null)
  const [projectSubPage, setProjectSubPage] = useState<SettingsVisitPosition['projectSubPage']>(
    returnPosition?.projectSubPage ?? null
  )
  return {
    returnPosition,
    activeSectionId,
    setActiveSectionId,
    generalSubPage,
    setGeneralSubPage,
    mcpServerSubPage,
    setMcpServerSubPage,
    projectSubPage,
    setProjectSubPage
  }
}
