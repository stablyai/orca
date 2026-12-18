import { defineFixture } from '../../../component-fixtures/component-fixture'
import type { ProjectHostSetupOption } from '@/lib/workspace/creation/project-host-setup-options'
import { listOpenShellRecipes } from '../../../../../shared/remote-runtime/openshell/openshell-recipe'
import WorkspaceRunTargetCombobox from './WorkspaceRunTargetCombobox'

// Shape produced by buildProjectHostSetupOptions with local + ephemeral VM setups and SSH hosts:
// the VM is dropped entirely, SSH hosts become needs-setup rows.
const options: ProjectHostSetupOption[] = [
  {
    id: 'mac',
    kind: 'ready',
    projectId: 'p',
    hostId: 'local',
    repoId: 'mac',
    label: 'Local Mac',
    detail: 'desktop-app',
    path: '/private/tmp/orca-38669/desktop-app'
  },
  ...['devbox', 'gpu-box', 'staging', 'bastion', 'build-01', 'build-02', 'pi'].map(
    (name): ProjectHostSetupOption => ({
      id: `needs-setup:ssh:${name}`,
      kind: 'needs-setup',
      projectId: 'p',
      hostId: `ssh:${name}`,
      label: name,
      detail: 'Project location not set',
      isAvailable: true,
      attention: false,
      canSetLocation: true
    })
  )
]

const openShellRecipes = listOpenShellRecipes({ enabled: true })

function Preview({
  vmSelected,
  openShell = false
}: {
  vmSelected: boolean
  openShell?: boolean
}): React.JSX.Element {
  return (
    <div className="h-[460px] p-4">
      <WorkspaceRunTargetCombobox
        hostOptions={openShell ? options.slice(0, 2) : options}
        hostValue={vmSelected ? 'vm' : 'mac'}
        hostExecutionHostId={vmSelected ? 'runtime:vm-1' : 'local'}
        onHostChange={() => {}}
        recipes={openShell ? openShellRecipes : []}
        recipeValue={openShell ? (openShellRecipes[0]?.id ?? null) : null}
        onAddSshHost={() => {}}
        onAddRemoteServer={() => {}}
        onConnectHost={async () => {}}
        onSetLocation={() => {}}
      />
    </div>
  )
}

const open = (frame: HTMLElement): void => {
  frame.querySelector<HTMLInputElement>('[aria-label="Run on"][role="combobox"]')?.focus()
}
export const vmSelectedClosed = defineFixture({ width: 420, render: () => <Preview vmSelected /> })
export const vmSelected = defineFixture({ ...vmSelectedClosed, interact: open })
export const localSelected = defineFixture({
  width: 420,
  render: () => <Preview vmSelected={false} />,
  interact: open
})

export const openShellRecipeMenu = defineFixture({
  width: 720,
  render: () => <Preview vmSelected={false} openShell />,
  interact: async (frame) => {
    open(frame)
    await new Promise((resolve) => setTimeout(resolve, 100))
    const row = [...frame.ownerDocument.querySelectorAll<HTMLElement>('[role="option"]')].find(
      (option) => option.textContent?.includes('Per-Workspace Environment')
    )
    row?.click()
    await new Promise((resolve) => setTimeout(resolve, 300))
  }
})
