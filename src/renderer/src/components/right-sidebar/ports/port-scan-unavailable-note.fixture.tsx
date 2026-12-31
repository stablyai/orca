import { defineFixture } from '../../../component-fixtures/component-fixture'
import { PortScanUnavailableNote } from './port-scan-unavailable-note'

// A failed host scan quotes a runtime socket path: one unbroken token wider than the sidebar.
const LONG_SOCKET_ERROR =
  'workspacePorts.scanHost failed: /home/dev/.orca/runtime/69f0c1a2b3d4e5f60718293a4b5c6d7e8f90a1b2/orcad-state.server.sock: connect ECONNREFUSED'

export const longSocketError = defineFixture({
  width: 280,
  render: () => <PortScanUnavailableNote subject="ssh:devbox-2" reason={LONG_SOCKET_ERROR} />,
  interact: (frame) => {
    const note = frame.firstElementChild
    if (!(note instanceof HTMLElement)) {
      throw new Error('expected the port scan unavailable note')
    }
    const textRange = document.createRange()
    textRange.selectNodeContents(note)
    if (textRange.getBoundingClientRect().width > note.clientWidth + 1) {
      throw new Error('The port scan error must wrap inside the sidebar')
    }
  }
})
