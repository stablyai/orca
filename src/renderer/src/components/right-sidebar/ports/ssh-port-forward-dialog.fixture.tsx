import { defineFixture } from '../../../component-fixtures/component-fixture'
import { SshPortForwardDialog } from './ssh-port-forward-dialog'

const LONG_ERROR =
  'connect ECONNREFUSED while forwarding to /home/dev/workspaces/acme_platform/services/billing_reconciliation_worker/.ssh/sockets/build-server.example.internal:22'

// A forwarding failure quotes the remote socket path; it must wrap inside the 340px dialog.
export const longConnectionError = defineFixture({
  width: 420,
  setup: () => {
    window.api.ssh.addPortForward = async () => {
      throw new Error(LONG_ERROR)
    }
  },
  render: () => (
    <SshPortForwardDialog
      state={{
        mode: 'add',
        owner: { kind: 'ssh', targetId: 'build-server' },
        defaults: { remotePort: 3000 }
      }}
      onClose={() => {}}
    />
  ),
  interact: async (frame) => {
    const doc = frame.ownerDocument
    const forward = doc.querySelector<HTMLButtonElement>('button[type="submit"]')
    if (!forward) {
      throw new Error('The port-forward dialog must render its submit button')
    }
    forward.click()
    for (let i = 0; i < 20 && !doc.body.textContent?.includes(LONG_ERROR); i += 1) {
      await new Promise((resolve) => requestAnimationFrame(resolve))
    }
    if (!doc.body.textContent?.includes(LONG_ERROR)) {
      throw new Error('A failed forward must show the long connection error')
    }
  }
})
