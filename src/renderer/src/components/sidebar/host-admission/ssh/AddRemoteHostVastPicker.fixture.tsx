import { Dialog, DialogContent } from '@/components/ui/dialog'
import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { EMPTY_FORM } from '../../../ssh-host-form/ssh-target-draft'
import { AddRemoteHostSshFormPanel } from './AddRemoteHostSshFormPanel'
import { AddRemoteHostVastPicker } from './AddRemoteHostVastPicker'
import type { VastPickerState } from './use-vast-instance-picker'

const frame = (state: VastPickerState): React.JSX.Element => (
  <Dialog open>
    <DialogContent className="flex max-h-[min(90vh,560px)] flex-col overflow-hidden sm:max-w-xl">
      <AddRemoteHostVastPicker
        state={state}
        onSelect={() => {}}
        onSaveKey={() => {}}
        onForgetKey={() => {}}
        onRefresh={() => {}}
        onBack={() => {}}
      />
    </DialogContent>
  </Dialog>
)

export const instances = defineFixture({
  width: 620,
  render: () =>
    frame({
      view: 'instances',
      truncated: false,
      rows: [
        {
          id: 101,
          label: 'trainer',
          status: 'running',
          gpuName: 'RTX 4090',
          gpuCount: 2,
          dollarsPerHour: 0.8125,
          ssh: { host: '203.0.113.7', port: 40022, route: 'direct' },
          alreadyInOrca: false
        },
        {
          id: 102,
          label: null,
          status: 'running',
          gpuName: 'RTX 3090',
          gpuCount: 1,
          dollarsPerHour: 0.21,
          ssh: { host: 'ssh7.vast.ai', port: 31235, route: 'proxy' },
          alreadyInOrca: true
        },
        {
          id: 103,
          label: 'eval-box',
          status: 'stopped',
          gpuName: 'A100',
          gpuCount: 1,
          dollarsPerHour: 0.05,
          ssh: null,
          alreadyInOrca: false
        }
      ]
    })
})

export const keyRejected = defineFixture({
  width: 620,
  render: () => frame({ view: 'key', error: 'key-rejected', saving: false })
})

// The add-host form after an instance was picked, with both fill links in its footer.
export const filledForm = defineFixture({
  width: 620,
  render: () => (
    <Dialog open>
      <DialogContent
        density="responsive"
        className="@container/ssh flex h-[min(30rem,calc(100dvh-3rem))] flex-col overflow-clip sm:max-w-xl"
      >
        <AddRemoteHostSshFormPanel
          form={{
            ...EMPTY_FORM,
            label: 'trainer',
            host: '203.0.113.7',
            port: '40022',
            username: 'root'
          }}
          disabled={false}
          preferAdvancedOpen={false}
          configIdentityAlias={null}
          vastFilledName="trainer"
          onFormChange={() => {}}
          onSubmit={() => {}}
          onCancel={() => {}}
          onFillFromConfig={() => {}}
          onFillFromVast={() => {}}
        />
      </DialogContent>
    </Dialog>
  )
})
