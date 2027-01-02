import { useAppStateValue } from '@/store/retained-views/app-state-view'
import type React from 'react'
import { createContext, useContext } from 'react'
import { cn } from '@/lib/class-names'
import type { SettingsSearchEntry } from '../search/settings-search'
import { settingScope } from '#shared/settings/host-owned-settings'
import {
  matchesSettingsSearchInSection,
  useSettingsSectionSearchContext
} from './settings-section-search-context'

/** `all` on this computer; with another host picked, only the rows that host saves itself. */
export type PickedHostRows = 'all' | 'host' | 'wsl-host'

const PickedHostRowsContext = createContext<PickedHostRows>('all')

/** Around a page that leaves this computer's rows out while another host is picked. */
export const PickedHostRowsProvider = PickedHostRowsContext.Provider

export function usePickedHostRows(): PickedHostRows {
  return useContext(PickedHostRowsContext)
}

export function showsPickedHostRow(
  row: Pick<SettingsSearchEntry, 'setting'>,
  rows: PickedHostRows
): boolean {
  return (
    rows === 'all' ||
    (row.setting !== undefined && settingScope(row.setting, rows === 'wsl-host') === 'host')
  )
}

type SearchableSettingProps = SettingsSearchEntry & {
  children: React.ReactNode
  className?: string
  forceVisible?: boolean
  id?: string
}

export function SearchableSetting({
  title,
  description,
  forceVisible = false,
  keywords,
  children,
  className,
  id,
  setting
}: SearchableSettingProps): React.JSX.Element | null {
  const query = useAppStateValue((state) => state.settingsSearchQuery)
  const sectionSearch = useSettingsSectionSearchContext()
  const pickedHostRows = usePickedHostRows()
  if (
    !showsPickedHostRow({ setting }, pickedHostRows) ||
    (!forceVisible &&
      !matchesSettingsSearchInSection(query, { id, title, description, keywords }, sectionSearch))
  ) {
    return null
  }

  return (
    <div
      data-settings-row=""
      data-settings-search-title={title}
      className={cn('scroll-mt-6 w-full', className)}
      id={id}
    >
      {children}
    </div>
  )
}
