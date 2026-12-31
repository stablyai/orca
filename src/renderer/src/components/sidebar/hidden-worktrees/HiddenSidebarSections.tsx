import React from 'react'
import HiddenProjectsSection from '../hidden-projects/HiddenProjectsSection'
import HiddenWorktreesSection from './HiddenWorktreesSection'

/** Hidden workspaces, then hidden projects, at the end of the workspace list. */
export default function HiddenSidebarSections(): React.JSX.Element {
  return (
    <>
      <HiddenWorktreesSection />
      <HiddenProjectsSection />
    </>
  )
}
