import { defineFixture } from '../../../component-fixtures/component-fixture'
import { Toaster } from '@/components/ui/sonner'
import { wslHostAddRefusalText } from '#shared/remote-runtime/wsl-hosts/wsl-host-failure-copy'
import { toastMoveFailed, refusalReason } from './wsl-bridge-move-distro'

const DISTRO = 'Ubuntu-24.04'
const URL = 'https://nodejs.org/dist/v24.22.3/node-v24.22.3-linux-x64.tar.gz'
const refusal = {
  ok: false,
  kind: 'failed',
  message: wslHostAddRefusalText('nodeDownload', { distro: DISTRO }).text,
  errorCode: 'nodeDownload',
  errorParams: { distro: DISTRO },
  failureDetail: `Neither this computer nor the host could download Node from ${URL}.`
} as const
const uncoded = {
  ok: false,
  kind: 'failed',
  message: `The server could not read its settings from ${URL}. This computer: ${URL}?mirror=example was refused by the proxy`
} as const

function Stage(): React.JSX.Element {
  return (
    <>
      <div className="h-[190px]" />
      <Toaster closeButton toastOptions={{ className: 'font-sans text-sm' }} />
    </>
  )
}

async function showFailure(frame: HTMLElement, failure: typeof refusal | typeof uncoded) {
  toastMoveFailed(DISTRO, refusalReason(failure), failure)
  await new Promise((resolve) => setTimeout(resolve, 400))
  // The toaster is fixed to the viewport corner; pin it inside the frame.
  const toaster = frame.ownerDocument.querySelector<HTMLElement>('[data-sonner-toaster]')
  if (!toaster) {
    throw new Error('The failure toast never appeared')
  }
  Object.assign(toaster.style, {
    position: 'absolute',
    top: '180px',
    left: '8px',
    right: 'auto',
    bottom: 'auto'
  })
  await new Promise((resolve) => setTimeout(resolve, 400))
}

export const nodeDownload = defineFixture({
  width: 440,
  render: () => <Stage />,
  interact: (frame) => showFailure(frame, refusal)
})

export const longUncodedError = defineFixture({
  width: 440,
  render: () => <Stage />,
  interact: (frame) => showFailure(frame, uncoded)
})
