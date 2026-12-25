import { useLayoutEffect } from 'react'
import type { SettingsNavSection } from '@/components/settings/navigation/settings-navigation-types'
import { useSettingsNavigationMetadata } from '@/components/settings/navigation/useSettingsNavigationMetadata'

export default function WorktreeJumpPaletteSettings({
  onSections
}: {
  onSections: (sections: SettingsNavSection[]) => void
}): null {
  const sections = useSettingsNavigationMetadata()
  useLayoutEffect(() => {
    onSections(sections)
  }, [onSections, sections])
  return null
}
