import { useMemo } from 'react'
import { searchSimulatorTabs } from '@/lib/simulator/search/simulator-palette-search'
import type { SearchableBrowserPage } from '@/lib/browser/palette/browser-palette-search'
import type { SearchableSimulatorTab } from '@/lib/simulator/search/simulator-palette-search-types'
import type { SearchableWorkspaceTab } from '@/lib/workspace/search/tabs/workspace-tab-search-types'
import {
  searchBrowserPagesWithReference,
  searchWorkspaceTabsWithReference,
  type TerminalSessionLookupState
} from '@/lib/workspace/search/tabs/tab-reference-palette-match'
import type { ParsedTabReference } from '../../../../../shared/tab-reference/parsed-tab-reference'
import type { OtherWindowTabOverview } from '../../../../../shared/window-ownership/window-ownership-contracts'
import type { PaletteSearchContext } from '../../../../../shared/palette-match/palette-ranking'
import type { Translate } from '@/i18n/use-translate'
import {
  buildBrowserPaletteItems,
  buildOpenTabPaletteItems,
  buildSimulatorPaletteItems,
  buildWorkspaceTabPaletteItems
} from './worktree-jump-palette-open-tab-items'

export function useWorktreeJumpPaletteTabMatches(args: {
  browserPageEntries: readonly SearchableBrowserPage[]
  simulatorTabEntries: readonly SearchableSimulatorTab[]
  workspaceTabEntries: readonly SearchableWorkspaceTab[]
  otherWindowOverview: readonly OtherWindowTabOverview[] | null
  deferredQuery: string
  parsedTabReference: ParsedTabReference | null
  paletteSearchContext: PaletteSearchContext
  languageRevision: number
  t: Translate
  terminalLookup: TerminalSessionLookupState
}) {
  const {
    browserPageEntries,
    simulatorTabEntries,
    workspaceTabEntries,
    otherWindowOverview,
    deferredQuery,
    parsedTabReference,
    paletteSearchContext,
    languageRevision,
    t,
    terminalLookup
  } = args
  const query = deferredQuery.trim()
  const browserMatches = useMemo(
    () =>
      searchBrowserPagesWithReference(
        browserPageEntries,
        query,
        parsedTabReference,
        otherWindowOverview,
        paletteSearchContext
      ),
    [browserPageEntries, otherWindowOverview, paletteSearchContext, parsedTabReference, query]
  )
  const simulatorMatches = useMemo(
    () => searchSimulatorTabs(simulatorTabEntries, query, { context: paletteSearchContext }, t),
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- simulator titles translate the default label.
    [simulatorTabEntries, query, paletteSearchContext, languageRevision, t]
  )
  const workspaceTabMatches = useMemo(
    () =>
      searchWorkspaceTabsWithReference(
        workspaceTabEntries,
        query,
        parsedTabReference,
        terminalLookup,
        paletteSearchContext
      ),
    [paletteSearchContext, parsedTabReference, query, terminalLookup, workspaceTabEntries]
  )
  const browserItems = useMemo(() => buildBrowserPaletteItems(browserMatches), [browserMatches])
  const simulatorItems = useMemo(
    () => buildSimulatorPaletteItems(simulatorMatches),
    [simulatorMatches]
  )
  const workspaceTabItems = useMemo(
    () => buildWorkspaceTabPaletteItems(workspaceTabMatches),
    [workspaceTabMatches]
  )
  const openTabItems = useMemo(
    () => buildOpenTabPaletteItems({ browserItems, simulatorItems, workspaceTabItems }),
    [browserItems, simulatorItems, workspaceTabItems]
  )
  return { browserItems, simulatorItems, workspaceTabItems, openTabItems }
}
