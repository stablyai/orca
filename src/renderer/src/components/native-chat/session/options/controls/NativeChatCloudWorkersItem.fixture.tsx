import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { stubCloudWorkers } from '../../../../../component-fixtures/cloud-workers-stub'
import { defineFixture } from '../../../../../component-fixtures/component-fixture'
import { NativeChatCloudWorkersItem } from './NativeChatCloudWorkersItem'

function OpenMenu({ chosen }: { chosen: 'on' | 'off' }): React.JSX.Element {
  const sessionId = `fixture-cloud-workers-${chosen}`
  stubCloudWorkers(sessionId, chosen)
  return (
    <div className="min-h-[150px] bg-chat-pane p-4">
      <DropdownMenu open>
        <DropdownMenuTrigger>Local</DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-72">
          <NativeChatCloudWorkersItem
            target={{ kind: 'local' }}
            sessionId={sessionId}
            agentLabel="Claude"
          />
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}

export const on = defineFixture({ width: 420, render: () => <OpenMenu chosen="on" /> })
export const off = defineFixture({ width: 420, render: () => <OpenMenu chosen="off" /> })
