import { defineFixture } from '../../../component-fixtures/component-fixture'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Button } from '@/components/ui/button'
import { TerminalQuickCommandsSubmenu } from './TerminalQuickCommandsSubmenu'

const noop = (): void => {}

export const savedPrompt = defineFixture({
  width: 720,
  render: () => (
    <div className="h-80 bg-background p-4">
      <DropdownMenu defaultOpen>
        <DropdownMenuTrigger asChild>
          <Button variant="outline">Chat actions</Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent>
          <TerminalQuickCommandsSubmenu
            hosts={[
              {
                hostId: 'local',
                label: 'This computer',
                repoCommands: [],
                globalCommands: [
                  {
                    id: 'review',
                    label: 'Review the current changes',
                    action: 'agent-prompt',
                    agent: 'claude',
                    prompt: 'Review the current changes.\nExplain the trade-offs.'
                  }
                ]
              }
            ]}
            hostLoadFailed={false}
            hostOwnershipPending={false}
            repoLabel={null}
            onAdd={noop}
            onClose={noop}
            onRun={noop}
            onInsertPrompt={noop}
          />
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  ),
  interact: async (frame) => {
    for (const label of ['Quick Commands', 'Review the current changes']) {
      const item = [...frame.ownerDocument.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
        (entry) => entry.textContent?.trim() === label
      )
      item?.focus()
      item?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
      await new Promise((resolve) => setTimeout(resolve, 180))
    }
  }
})
