import { defineFixture } from '@/component-fixtures/component-fixture'
import type { ComputerLivePreviewTarget } from '../../../../../shared/computer/computer-live-preview-types'
import {
  INITIAL_COMPUTER_USE_LIVE_PREVIEW_VIEW,
  type ComputerUseLivePreviewView
} from './computer-use-live-preview-view'
import { NativeChatComputerUsePreview } from './NativeChatComputerUsePreview'
import { NativeChatComputerUseStrip } from './NativeChatComputerUseStrip'

const FORM: ComputerLivePreviewTarget = {
  revision: 1,
  appName: 'Preview Form',
  windowId: 101,
  windowTitle: 'Signup form',
  ageMs: 400
}

const SYNTHETIC_WINDOW = `data:image/svg+xml;utf8,${encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" width="760" height="600" viewBox="0 0 760 600">
    <rect width="760" height="600" fill="#f6f7fb"/><rect width="760" height="64" fill="#1f2328"/>
    <circle cx="34" cy="32" r="10" fill="#555"/><circle cx="66" cy="32" r="10" fill="#555"/><circle cx="98" cy="32" r="10" fill="#555"/>
    <rect y="64" width="760" height="80" fill="#3b5bdb"/>
    <text x="28" y="114" font-family="sans-serif" font-size="28" fill="#fff">Signup form (synthetic)</text>
    <rect x="28" y="250" width="674" height="64" rx="10" fill="#fff" stroke="#c5cad6" stroke-width="2"/>
    <text x="46" y="292" font-family="sans-serif" font-size="26" fill="#1d2330">Ada Lovelace</text>
    <rect x="28" y="380" width="674" height="64" rx="10" fill="#fff" stroke="#c5cad6" stroke-width="2"/>
    <rect x="28" y="470" width="140" height="62" rx="10" fill="#3b5bdb"/>
    <text x="52" y="510" font-family="sans-serif" font-size="26" fill="#fff">Submit</text>
  </svg>`
)}`

function preview(view: Partial<ComputerUseLivePreviewView>, ended = false) {
  return () => (
    <div className="h-80 bg-background">
      <NativeChatComputerUsePreview
        view={{ ...INITIAL_COMPUTER_USE_LIVE_PREVIEW_VIEW, target: FORM, ...view }}
        fallbackTarget={FORM}
        ended={ended}
        position={{ x: 8, y: 8 }}
        onMove={() => {}}
        onClose={() => {}}
        onOpenPermissionSettings={() => {}}
      />
    </div>
  )
}

const FRAME = { revision: 1, src: SYNTHETIC_WINDOW, width: 760, height: 600 }

export const strip = defineFixture({
  width: 640,
  render: () => (
    <div className="native-chat-appearance bg-background py-3">
      <NativeChatComputerUseStrip target={FORM} previewOpen={false} onToggle={() => {}} />
    </div>
  )
})

export const live = defineFixture({ width: 340, render: preview({ status: 'live', frame: FRAME }) })

export const switching = defineFixture({
  width: 340,
  render: preview({
    status: 'switching',
    target: { ...FORM, revision: 2, appName: 'Preview Counter', windowTitle: 'Counter' }
  })
})

export const waitingForFrame = defineFixture({
  width: 340,
  render: preview({ status: 'live', frame: FRAME, waiting: true })
})

export const permissionDenied = defineFixture({
  width: 340,
  render: preview({ status: 'unavailable', reason: 'permission_denied' })
})

export const unsupported = defineFixture({
  width: 340,
  render: preview({ status: 'unavailable', reason: 'unsupported' })
})

export const screenLocked = defineFixture({
  width: 340,
  render: preview({ status: 'unavailable', reason: 'screen_locked' })
})

export const ended = defineFixture({
  width: 340,
  render: preview({ status: 'live', frame: FRAME }, true)
})
