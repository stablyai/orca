// Skills › Install shared skill › target fields on a PC whose Ubuntu distro has its own host.
import { useState } from 'react'
import type { AppState } from '@/store/types'
import { useWslHostHold } from '@/runtime/hosts/wsl/use-wsl-host-hold'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import type { WslHostConnectionState } from '#shared/remote-runtime/wsl-hosts/wsl-host-types'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { SkillInstallDialogFooter } from './SkillInstallDialogFooter'
import { SkillInstallTargetFields } from './SkillInstallTargetFields'

const UBUNTU: AppState['runtimeEnvironments'][number] = {
  id: 'ubuntu-host',
  name: 'Ubuntu',
  createdAt: 1,
  updatedAt: 1,
  lastUsedAt: null,
  runtimeId: null,
  endpoints: [],
  preferredEndpointId: '',
  orcadDeployment: { kind: 'wsl', distro: 'Ubuntu', localPort: 1, remotePort: 1 }
}

function Fields({ initial }: { initial: string }): React.JSX.Element {
  const [environmentId, setEnvironmentId] = useState(initial)
  const [target, setTarget] = useState<{ kind: 'wsl'; distro: string } | null>(null)
  const hostHold = useWslHostHold(environmentId)
  return (
    <div className="space-y-4 bg-background p-6">
      <SkillInstallTargetFields
        environmentId={environmentId}
        onEnvironmentChange={setEnvironmentId}
        scope="global"
        onScopeChange={() => undefined}
        workspace=""
        onWorkspaceChange={() => undefined}
        executionTarget={target}
        onExecutionTargetChange={setTarget}
        runtimeEnvironments={[UBUNTU]}
        runtimeStatus={new Map()}
        hostHold={hostHold}
        workspaceChoices={[]}
        providers={new Set(['claude', 'codex'])}
        detectedAgents={null}
        onProvidersChange={() => undefined}
      />
      <SkillInstallDialogFooter
        activeOperationId={null}
        busy={false}
        hasBundleVersion={false}
        hasPreview
        resolvingInitialLink={false}
        result={null}
        scope="global"
        workspace=""
        hostHeld={hostHold !== null}
        onCancelInstall={() => undefined}
        onClose={() => undefined}
        onInspect={() => undefined}
        onInstall={() => undefined}
      />
    </div>
  )
}

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

const fields = (
  state: WslHostConnectionState,
  { on = true, choose }: { on?: boolean; choose?: 'open' | 'pick' } = {}
) =>
  defineFixture({
    width: 560,
    store: {
      runtimeEnvironments: [UBUNTU],
      wslHostStatuses: {
        [UBUNTU.id]: { environmentId: UBUNTU.id, distro: 'Ubuntu', state, detail: null }
      },
      settings: { ...getDefaultSettings('/home/me'), experimentalWslHosts: on }
    },
    setup: () => {
      Object.assign(window.api.runtimeEnvironments, { wslHosts: {} })
      Object.assign(window.api.skills, { listWslDistros: async () => ['Ubuntu', 'Debian'] })
    },
    interact: async (frame) => {
      if (!choose) {
        return
      }
      await wait(100)
      const trigger = [...frame.querySelectorAll('button')].find((button) =>
        button.id.endsWith('-execution')
      )
      trigger?.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })
      )
      await wait(100)
      if (choose === 'pick') {
        const option = [...document.querySelectorAll<HTMLElement>('[role=option]')].at(1)
        option?.focus()
        option?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
        await wait(300)
      }
    },
    render: () => <Fields initial="local" />
  })

export const hostReadyList = fields('ready', { choose: 'open' })
export const hostsOffList = fields('ready', { on: false, choose: 'open' })
export const chosenReady = fields('ready', { choose: 'pick' })
export const chosenStopped = fields('distro-stopped', { choose: 'pick' })
export const chosenConnecting = fields('connecting', { choose: 'pick' })
