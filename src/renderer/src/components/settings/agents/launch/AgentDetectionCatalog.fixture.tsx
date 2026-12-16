import { StrictMode, useRef, useState } from 'react'
import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { getAgentCatalog, type AgentCatalogEntry } from '@/lib/agent-catalog/agent-catalog'
import { AgentDetectionCatalog } from './AgentDetectionCatalog'
import { Button } from '../../../ui/button'
import { SettingsGroup } from '../../section-layout/SettingsGroup'
import { SettingsSwitchRow } from '../../form-controls/SettingsFormControls'
import { scrollSubsectionIntoView } from '../../navigation/settings-navigation-foundations'
import { getSettingsTitleTargetId } from '../../section-layout/settings-target-highlight'
import { revealInstalledAgentChoice } from '../surfaces/installed-agent-choice-reveal'
import {
  AgentCliVersionPill,
  type AgentCliVersionPillView
} from '../../../agent-cli-update/AgentCliVersionPill'

function AgentLists({ short = false }: { short?: boolean }): React.JSX.Element {
  const catalog = getAgentCatalog()
  const [installed, setInstalled] = useState(
    () => new Set(catalog.slice(0, short ? 1 : 12).map((agent) => agent.id))
  )
  const [command, setCommand] = useState<string>()
  const [deferSave, setDeferSave] = useState(false)
  const [cliMissing, setCliMissing] = useState(false)
  const [firstEnabled, setFirstEnabled] = useState(true)
  const complete = useRef<(() => void) | null>(null)
  const shown = short ? catalog.slice(0, 2) : catalog
  const moving = shown[0]
  const rowProps = (agent: AgentCatalogEntry, detected: boolean) => ({
    agentId: agent.id,
    label: agent.label,
    homepageUrl: agent.homepageUrl,
    defaultCmd: agent.cmd,
    defaultArgs: '',
    defaultEnv: {},
    isDetected: agent === moving ? false : detected,
    isEnabled: agent === moving ? firstEnabled : true,
    cmdOverride: agent === moving ? command : undefined,
    argsOverride: '',
    envOverride: {},
    opensAs:
      agent === moving
        ? cliMissing
          ? { value: 'cli' as const, cliMissing: true, onChange: () => {} }
          : { value: 'chat' as const, cliMissing: false, onChange: () => {} }
        : undefined,
    permissionChoice:
      agent === moving
        ? {
            choice: 'own' as const,
            defaultChoice: 'full-access' as const,
            choices: ['own', 'full-access'] as const,
            source: 'agent' as const,
            flag: '',
            argsSetPermission: false,
            onSelect: () => {}
          }
        : undefined,
    onSetEnabled: () => {},
    onSaveOverride: async (value: string) => {
      if (deferSave) {
        await new Promise<void>((resolve) => {
          complete.current = resolve
        })
      }
      if (agent === moving) {
        setCommand(value)
      }
    },
    onSaveArgs: () => {},
    onSaveEnv: () => {}
  })
  const toggleInstalled = (): void =>
    setInstalled((previous) => {
      const next = new Set(previous)
      if (!next.delete(moving.id)) {
        next.add(moving.id)
      }
      return next
    })
  return (
    <StrictMode>
      <div className="settings-view-shell space-y-4">
        <div className="flex flex-wrap gap-2" data-fixture-controls="">
          {[0, 1500].map((delay) => (
            <Button
              key={delay}
              variant="outline"
              size="xs"
              // The delayed move leaves time to focus a field in the row, as when detection finishes.
              onClick={() => setTimeout(toggleInstalled, delay)}
            >
              {delay ? 'Move first agent in 1.5s' : 'Move first agent'}
            </Button>
          ))}
          <Button variant="outline" size="xs" onClick={() => setCliMissing(!cliMissing)}>
            CLI missing: {String(cliMissing)}
          </Button>
          <Button variant="outline" size="xs" onClick={() => setFirstEnabled(!firstEnabled)}>
            First agent enabled: {String(firstEnabled)}
          </Button>
          <Button variant="outline" size="xs" onClick={() => setDeferSave(!deferSave)}>
            Defer saves: {String(deferSave)}
          </Button>
          <Button
            variant="outline"
            size="xs"
            onClick={() => {
              complete.current?.()
              complete.current = null
            }}
          >
            Finish save
          </Button>
          <Button
            variant="outline"
            size="xs"
            onClick={() =>
              scrollSubsectionIntoView(
                getSettingsTitleTargetId(shown.at(-1)!.label),
                document.querySelector('[data-fixture-settings-page]')
              )
            }
          >
            Jump to last agent
          </Button>
          <Button variant="outline" size="xs" onClick={revealInstalledAgentChoice}>
            Choose per agent
          </Button>
        </div>
        <div data-fixture-settings-page="" className="scrollbar-sleek h-[900px] overflow-auto p-8">
          <div className="mx-auto max-w-[720px] space-y-8">
            <h2 className="text-xl font-semibold">Agents</h2>
            <AgentDetectionCatalog
              detectedAgents={shown.filter((agent) => installed.has(agent.id))}
              undetectedAgents={shown.filter((agent) => !installed.has(agent.id))}
              detectionPending={false}
              detectionFailed={false}
              isRefreshing={false}
              activeServerEnvironmentId={null}
              activeServerName={null}
              onRefresh={() => {}}
              getRowProps={rowProps}
            />
            <SettingsGroup title="Codex history">
              <SettingsSwitchRow
                label="Share history with Codex"
                description="Use past chats as context"
                checked
                onChange={() => {}}
              />
            </SettingsGroup>
            <SettingsGroup title="This computer">
              <SettingsSwitchRow label="Agent status hooks" checked onChange={() => {}} />
            </SettingsGroup>
          </div>
        </div>
      </div>
    </StrictMode>
  )
}

export const overflowing = defineFixture({ width: 860, render: () => <AgentLists /> })
export const fitting = defineFixture({ width: 860, render: () => <AgentLists short /> })
export const narrow = defineFixture({ width: 440, render: () => <AgentLists /> })

const expandSecondRow = (frame: HTMLElement): void => {
  frame.querySelectorAll<HTMLElement>('button[aria-controls][aria-label]')[1]?.click()
}
export const expanded = defineFixture({
  width: 860,
  render: () => <AgentLists />,
  interact: expandSecondRow
})
export const narrowExpanded = defineFixture({
  width: 440,
  render: () => <AgentLists />,
  interact: expandSecondRow
})

// Every pill state, by row: current, runnable update (with Update), manual update, chat runtime, still probing.
const VERSION_ROWS: { view: AgentCliVersionPillView | null; update?: true }[] = [
  { view: { installed: '2.1.12' } },
  { view: { installed: '2.1.12', latest: '2.1.15' }, update: true },
  {
    view: {
      installed: '0.40.0',
      latest: '0.41.2',
      manual: { command: 'brew upgrade --cask codex' }
    }
  },
  { view: { installed: '1.4.0' } },
  { view: null }
]

function VersionRows(): React.JSX.Element {
  const shown = getAgentCatalog().slice(0, VERSION_ROWS.length)
  const rowProps = (agent: AgentCatalogEntry) => {
    const row = VERSION_ROWS[shown.indexOf(agent)]
    return {
      agentId: agent.id,
      label: agent.label,
      homepageUrl: agent.homepageUrl,
      defaultCmd: agent.cmd,
      defaultArgs: '',
      defaultEnv: {},
      isDetected: true,
      isEnabled: true,
      cmdOverride: undefined,
      argsOverride: '',
      envOverride: {},
      version: row?.view ? <AgentCliVersionPill {...row.view} /> : undefined,
      cliUpdate: row?.update ? (
        <Button type="button" variant="outline" size="xs">
          Update
        </Button>
      ) : undefined,
      onSetEnabled: () => {},
      onSaveOverride: () => {},
      onSaveArgs: () => {},
      onSaveEnv: () => {}
    }
  }
  return (
    <div className="settings-view-shell p-8">
      <div className="mx-auto max-w-[720px]">
        <AgentDetectionCatalog
          detectedAgents={shown}
          undetectedAgents={[]}
          detectionPending={false}
          detectionFailed={false}
          isRefreshing={false}
          activeServerEnvironmentId={null}
          activeServerName={null}
          onRefresh={() => {}}
          getRowProps={rowProps}
        />
      </div>
    </div>
  )
}

export const versions = defineFixture({ width: 860, render: () => <VersionRows /> })
export const versionsNarrow = defineFixture({ width: 440, render: () => <VersionRows /> })
// Hovers the manual update's pill so its hint shows.
export const versionManualHint = defineFixture({
  width: 860,
  render: () => <VersionRows />,
  interact: async (frame) => {
    frame
      .querySelector('span[tabindex="0"]')
      ?.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerType: 'mouse' }))
    await new Promise((resolve) => setTimeout(resolve, 900))
  }
})
