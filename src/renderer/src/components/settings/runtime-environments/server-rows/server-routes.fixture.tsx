import { useState } from 'react'
import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { DirectRouteController } from '../../../../../../shared/remote-runtime/routes/direct-route-controller'
import { runRouteCommand } from '../../../../../../shared/remote-runtime/routes/route-commands'
import { RouteError } from '../../../../../../shared/remote-runtime/routes/route-preferences'
import { ServerRoutes } from './server-routes'

const lan = 'ws://192.168.0.6:6768'
const vpn = 'ws://100.85.0.6:6768'

function exampleController(pinned: boolean) {
  const controller = new DirectRouteController(
    vpn,
    {
      version: 1,
      revision: 3,
      orderEdited: true,
      pinnedId: pinned ? 'paired' : null,
      hiddenKeys: [],
      routes: [
        { id: 'r1-0', source: 'learned', url: lan },
        { id: 'paired', source: 'paired' },
        { id: 'r2-0', source: 'manual', url: 'wss://workstation.example.org:443' }
      ]
    },
    {
      probe: async (endpoint) => {
        if (endpoint === lan) {
          throw new RouteError('unreachable')
        }
        return { value: endpoint }
      },
      discover: async () => [lan, vpn],
      save: async () => {},
      changed: () => {}
    }
  )
  controller.noteAttempt(null, 'r1-0')
  controller.connected('paired')
  return controller
}

function RoutesExample({ pinned = false }: { pinned?: boolean }) {
  const [controller] = useState(() => exampleController(pinned))
  const [snapshot, setSnapshot] = useState(() => controller.snapshot())
  return (
    <div className="rounded-md border border-border bg-muted/30 px-3 py-2.5 text-xs">
      <ServerRoutes
        snapshot={snapshot}
        busy={false}
        run={async (command) => {
          const result = await runRouteCommand(controller, command)
          setSnapshot(controller.snapshot())
          return result.ok ? undefined : result.problem
        }}
      />
    </div>
  )
}

export const fallback = defineFixture({ width: 510, render: () => <RoutesExample /> })
export const narrow = defineFixture({ width: 330, render: () => <RoutesExample pinned /> })
