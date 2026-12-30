import { defineFixture } from '../../component-fixtures/component-fixture'
import { wslHostStatusDetailText } from '../../../../shared/remote-runtime/wsl-hosts/wsl-host-failure-copy'
import { WslHostSetAsideDialog } from './WslHostSetAsideDialog'

const actions = { onOpenChange: () => {}, onConfirm: () => {} }

export const confirm = defineFixture({
  width: 560,
  render: () => <WslHostSetAsideDialog distro="Ubuntu" {...actions} />
})

export const serverStillRunning = defineFixture({
  width: 560,
  render: () => (
    <WslHostSetAsideDialog
      distro="Ubuntu"
      refusal={
        wslHostStatusDetailText('setAsideServerRunning', { distro: 'Ubuntu', pid: 4242 }).text
      }
      {...actions}
    />
  )
})
