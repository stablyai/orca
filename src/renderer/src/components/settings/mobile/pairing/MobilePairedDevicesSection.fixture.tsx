import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { MobilePairedDevicesSection } from './MobilePairedDevicesSection'
import {
  replacePairedMobileDevices,
  usePairedMobileDevices
} from '../../../mobile/paired-mobile-devices'

const day = Date.UTC(2026, 11, 9)
const devices = [
  { deviceId: 'ipad', name: 'iPad', detectedName: 'iPad', pairedAt: day, lastSeenAt: day },
  {
    deviceId: 'iphone',
    name: 'Work iPhone',
    detectedName: 'iPhone',
    nickname: 'Work iPhone',
    pairedAt: day,
    lastSeenAt: day
  }
]
const render = () => (
  <MobilePairedDevicesSection devices={devices} hasQrCode={false} onRevokeDevice={() => {}} />
)
const paint = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))

async function openMenu(frame: HTMLElement): Promise<void> {
  const trigger = frame.querySelector<HTMLButtonElement>(
    'button[aria-label="Actions for Work iPhone"]'
  )
  if (!trigger) {
    throw new Error('Missing device menu')
  }
  trigger.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }))
  await paint()
}

async function openRename(frame: HTMLElement): Promise<void> {
  await openMenu(frame)
  const rename = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
    (item) => item.textContent?.trim() === 'Rename'
  )
  if (!rename) {
    throw new Error('Missing Rename action')
  }
  rename.click()
  await paint()
}

export const paired = defineFixture({ width: 560, render })
function EditableDevices(): React.JSX.Element {
  const { devices: current } = usePairedMobileDevices({ enabled: false, refreshOnMount: false })
  return (
    <MobilePairedDevicesSection devices={current} hasQrCode={false} onRevokeDevice={() => {}} />
  )
}
export const editable = defineFixture({
  width: 560,
  setup: () => replacePairedMobileDevices(devices),
  render: () => <EditableDevices />
})
export const menu = defineFixture({ width: 560, render, interact: openMenu })
export const rename = defineFixture({ width: 560, render, interact: openRename })
export const saveFailed = defineFixture({
  width: 560,
  render,
  setup: () => {
    window.api.mobile.setDeviceNickname = async () => ({ saved: false })
  },
  interact: async (frame) => {
    await openRename(frame)
    const form = document.querySelector<HTMLFormElement>('[role="dialog"] form')
    if (!form) {
      throw new Error('Missing rename form')
    }
    form.requestSubmit()
    await paint()
  }
})

export const browserMenu = defineFixture({
  width: 560,
  render: () => (
    <MobilePairedDevicesSection
      devices={[{ deviceId: 'iphone', name: 'Work iPhone', pairedAt: day, lastSeenAt: day }]}
      hasQrCode={false}
      onRevokeDevice={() => {}}
    />
  ),
  interact: openMenu
})
