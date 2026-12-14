import React from 'react'
import SetupScriptPromptCard from './setup-script-prompts/SetupScriptPromptCard'
import { SidebarUpdatePillGate } from './updates/SidebarUpdatePillGate'
import SidebarToolbar from './chrome/SidebarToolbar'

/** The sidebar's bottom actions; the top band docks them under the nav column. */
export function SidebarFooter(props: {
  workspaceBoardAvailable: boolean
  workspaceBoardOpen: boolean
  workspaceBoardDragPreviewOpen: boolean
  onWorkspaceBoardToggle: () => void
}): React.JSX.Element {
  return (
    <>
      <SetupScriptPromptCard />
      <SidebarUpdatePillGate />
      <SidebarToolbar
        workspaceBoardAvailable={props.workspaceBoardAvailable}
        workspaceBoardOpen={props.workspaceBoardOpen}
        workspaceBoardDragPreviewOpen={props.workspaceBoardDragPreviewOpen}
        onWorkspaceBoardToggle={props.onWorkspaceBoardToggle}
      />
    </>
  )
}
