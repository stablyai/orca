import WslMovedProjectsSection from '../wsl-move/WslMovedProjectsSection'
import HiddenProjectsSection from './hidden-projects/HiddenProjectsSection'
import ImportedChatsSection from './imported-chats/ImportedChatsSection'

export function AdditionalProjectSections(): React.JSX.Element {
  return (
    <>
      <WslMovedProjectsSection />
      <ImportedChatsSection />
      <HiddenProjectsSection />
    </>
  )
}
