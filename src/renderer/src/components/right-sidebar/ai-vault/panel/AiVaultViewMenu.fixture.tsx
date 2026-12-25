import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { VaultViewMenu } from './AiVaultPanelControls'

const noop = () => {}

function menu(searching: boolean) {
  return defineFixture({
    width: 320,
    render: () => (
      // Tall enough for the portaled menu, which opens under its trigger.
      <div className="flex h-[1180px] justify-end bg-sidebar p-2">
        <VaultViewMenu
          searching={searching}
          agents={['claude', 'codex']}
          group="project"
          hideEmptySessions={false}
          hideBackgroundRuns
          sessionLimit={500}
          adjustmentCount={1}
          onAgentEnabledChange={noop}
          onAllAgentsEnabledChange={noop}
          onGroupChange={noop}
          onHideEmptySessionsChange={noop}
          onHideBackgroundRunsChange={noop}
          onSessionLimitChange={noop}
          onReset={noop}
        />
      </div>
    ),
    interact: async (frame) => {
      // Radix menus open on pointerdown, not click.
      frame
        .querySelector('button')
        ?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }))
      // The new option sits below the agent list, past the fold of a short viewport.
      await new Promise((resolve) => setTimeout(resolve, 200))
      const content = document.querySelector('[role="menu"]')
      content?.scrollTo({ top: content.scrollHeight })
    }
  })
}

export const browsing = menu(false)
export const searching = menu(true)
