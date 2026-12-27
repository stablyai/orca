import { defineFixture } from '../../../../component-fixtures/component-fixture'
import type { Project } from '../../../../../../shared/project/project-types'
import { ProjectInstructionsSection } from './ProjectInstructionsSection'

const project: Project = {
  id: 'proj-orca',
  displayName: 'Orca',
  badgeColor: '#3b82f6',
  sourceRepoIds: ['orca'],
  createdAt: 1,
  updatedAt: 1
}

function frame(shown: Project): React.JSX.Element {
  return (
    <div className="settings-view-shell bg-background px-8 py-6">
      <ProjectInstructionsSection project={shown} updateProject={() => true} forceVisible />
    </div>
  )
}

export const empty = defineFixture({ width: 784, render: () => frame(project) })

export const withPath = defineFixture({
  width: 784,
  render: () => frame({ ...project, config: { instructionsPath: '.orca/crew.md' } })
})

export const outsideProject = defineFixture({
  width: 784,
  render: () => frame(project),
  interact: async (root) => {
    const input = root.querySelector('input')
    if (!input) {
      return
    }
    input.focus()
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(
      input,
      '../shared/crew.md'
    )
    input.dispatchEvent(new Event('input', { bubbles: true }))
    input.blur()
  }
})
