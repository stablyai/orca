import { useAppStateValue } from '@/store/retained-views/app-state-view'
import type React from 'react'
import { createContext, useContext } from 'react'
import { cn } from '@/lib/class-names'
import type { SettingsSearchEntry } from '../search/settings-search'
import type { SettingsHostScope } from '@/runtime/hosts/selection/settings-host-scope'
import { showsPickedHostRow } from '../host-scope/picked-host-rows'
import {
  matchesSettingsSearchInSection,
  useSettingsSectionSearchContext
} from './settings-section-search-context'

/** Around a page that leaves this computer's rows out while another host is picked. */
export const PickedHostRowsContext = createContext<SettingsHostScope['rows']>(undefined)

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
  targetSectionId = ''
}: SearchableSettingProps): React.JSX.Element | null {
  const query = useAppStateValue((state) => state.settingsSearchQuery)
  const sectionSearch = useSettingsSectionSearchContext()
  const pickedHostRows = useContext(PickedHostRowsContext)
  if (
    !showsPickedHostRow(id ?? targetSectionId, pickedHostRows) ||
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
