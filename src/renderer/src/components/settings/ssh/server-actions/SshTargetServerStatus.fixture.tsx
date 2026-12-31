import type { SshManagedServerServingNote, SshTarget } from '#shared/remote-runtime/ssh/ssh-types'
import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { SshTargetServerStatusLine } from './SshTargetServerStatus'

const target: SshTarget = {
  id: 'fixture-host',
  label: 'build-box',
  host: 'build-box.example',
  port: 22,
  username: 'dev'
}

function notServing(note: Partial<SshManagedServerServingNote>): React.JSX.Element {
  return (
    <div className="w-[560px]">
      <SshTargetServerStatusLine
        target={target}
        state={{
          targetId: target.id,
          status: 'connected',
          error: null,
          reconnectAttempt: 0,
          managedServer: {
            kind: 'managed',
            environmentId: 'fixture-environment',
            serving: { state: 'unverifiable', detail: 'made-up raw error', ...note }
          }
        }}
      />
    </div>
  )
}

export const diskFull = defineFixture({ render: () => notServing({ hostWrites: 'disk-full' }) })
export const noWriteAccess = defineFixture({ render: () => notServing({ hostWrites: 'no-write' }) })
export const filesMissing = defineFixture({ render: () => notServing({ programMissing: true }) })
