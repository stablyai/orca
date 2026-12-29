import { defineFixture } from '../../../component-fixtures/component-fixture'
import type { AutomationListItemSelector } from '../../../../../shared/automations/ownership/automation-list-scope'
import { SshTargetDestructiveActions } from '../../settings/ssh/targets/SshTargetDestructiveActions'
import { HostRemoveDialog } from './HostRemoveDialogSurface'

const buildBox: AutomationListItemSelector = {
  kind: 'ssh',
  targetId: 'build-box',
  targetGeneration: 1
}

function stubAutomations(selectors: readonly AutomationListItemSelector[]): void {
  const result = {
    automations: selectors.map((_, index) => ({ id: `a-${index}`, enabled: true })),
    items: selectors.map((selector, index) => ({ automationId: `a-${index}`, selector }))
  }
  window.api.runtime.call = () =>
    Promise.resolve({ id: 'fixture', ok: true, result, _meta: { runtimeId: 'fixture' } })
}

function hostDialog(selectors: readonly AutomationListItemSelector[]) {
  return defineFixture({
    setup: () => stubAutomations(selectors),
    render: () => (
      <HostRemoveDialog
        open
        onOpenChange={() => {}}
        hostId="ssh:build-box"
        label="build-box"
        target={{ kind: 'ssh', targetId: 'build-box' }}
      />
    )
  })
}

export const twoAutomations = hostDialog([buildBox, buildBox, { kind: 'self' }])
export const oneAutomation = hostDialog([buildBox])
export const noAutomations = hostDialog([{ kind: 'self' }])

export const settingsBulkRemove = defineFixture({
  setup: () => stubAutomations([buildBox, buildBox]),
  render: () => (
    <SshTargetDestructiveActions onRemove={async () => {}}>
      {({ requestBulkRemove }) => (
        <button
          type="button"
          onClick={() =>
            requestBulkRemove({
              targets: [
                { id: 'build-box', label: 'build-box' },
                { id: 'staging', label: 'staging' }
              ],
              connectedCount: 1
            })
          }
        >
          Open
        </button>
      )}
    </SshTargetDestructiveActions>
  ),
  interact: (frame) => {
    frame.querySelector('button')?.click()
  }
})
export const settingsPlainRemove = defineFixture({
  setup: () => stubAutomations([buildBox, buildBox]),
  render: () => (
    <SshTargetDestructiveActions onRemove={async () => {}}>
      {({ requestRemove }) => (
        <button
          type="button"
          onClick={() => requestRemove({ id: 'build-box', label: 'build-box' })}
        >
          Open
        </button>
      )}
    </SshTargetDestructiveActions>
  ),
  interact: (frame) => {
    frame.querySelector('button')?.click()
  }
})
