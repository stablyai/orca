import { useAppStateValue } from '@/store/retained-views/app-state-view'
import type React from 'react'
import { cn } from '@/lib/class-names'
import type { SettingsSearchEntry } from '../search/settings-search'
import {
  matchesSettingsSearchInSection,
  useSettingsSectionSearchContext
} from './settings-section-search-context'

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
  id
}: SearchableSettingProps): React.JSX.Element | null {
  const query = useAppStateValue((state) => state.settingsSearchQuery)
  const sectionSearch = useSettingsSectionSearchContext()
  if (
    !forceVisible &&
    !matchesSettingsSearchInSection(query, { id, title, description, keywords }, sectionSearch)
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
