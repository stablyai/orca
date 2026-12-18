import React from 'react'
import HiddenProjectsSection from '../hidden-projects/HiddenProjectsSection'
import HiddenWorktreesSection from './HiddenWorktreesSection'

/** Hidden workspaces, then hidden projects, under the Projects list. */
export default function HiddenSidebarSections(): React.JSX.Element {
  return (
    <>
      <HiddenWorktreesSection />
      <HiddenProjectsSection />
    </>
  )
}
