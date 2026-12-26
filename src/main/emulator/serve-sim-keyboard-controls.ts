import WebSocket from 'ws'
import { EmulatorError } from './emulator-errors'
import { sendServeSimFrameSequence } from './emulator-gesture-sender'

const TOGGLE_SOFTWARE_KEYBOARD_FRAME = Uint8Array.of(0x0c)
const HARDWARE_KEYBOARD_OPTION = 'hardware-keyboard'
// Reading the state also reads every other simulator setting, a few seconds on a busy Mac.
const SETTINGS_TIMEOUT_MS = 20_000

export function toggleSimulatorSoftwareKeyboard(wsUrl: string): Promise<void> {
  return sendServeSimFrameSequence(wsUrl, [TOGGLE_SOFTWARE_KEYBOARD_FRAME])
}

/** serve-sim's last explicit value for this boot, else its best guess; null when it can't tell. */
export async function readSimulatorHardwareKeyboard(
  wsUrl: string,
  udid: string
): Promise<boolean | null> {
  const reply = await requestServeSimSettings(wsUrl, { device: udid })
  const status = asRecord(reply.status)[HARDWARE_KEYBOARD_OPTION]
  return status === 'on' ? true : status === 'off' ? false : null
}

export async function setSimulatorHardwareKeyboard(
  wsUrl: string,
  udid: string,
  enabled: boolean
): Promise<void> {
  await requestServeSimSettings(wsUrl, {
    device: udid,
    option: HARDWARE_KEYBOARD_OPTION,
    value: enabled ? 'on' : 'off'
  })
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? { ...value } : {}
}

/** One request on the helper's settings channel, which takes an explicit value; the input socket only toggles. */
function requestServeSimSettings(
  wsUrl: string,
  ui: { device: string; option?: string; value?: string }
): Promise<Record<string, unknown>> {
  const { host } = new URL(wsUrl)
  return new Promise((resolve, reject) => {
    // The helper only answers for a device with a live session, which an input socket opens.
    const session = new WebSocket(wsUrl, { perMessageDeflate: false })
    let settings: WebSocket | null = null
    const finish = (settle: () => void): void => {
      clearTimeout(timer)
      session.close()
      settings?.close()
      settle()
    }
    const fail = (message: string): void =>
      finish(() => reject(new EmulatorError('emulator_error', message)))
    const timer = setTimeout(
      () => fail('The simulator did not answer the keyboard request in time.'),
      SETTINGS_TIMEOUT_MS
    )
    session.on('error', (error) => fail(error.message))
    session.on('open', () => {
      settings = new WebSocket(`ws://${host}/exec-ws`, {
        origin: `http://${host}`,
        perMessageDeflate: false
      })
      settings.on('error', (error) => fail(error.message))
      settings.on('close', () => fail('The simulator closed the keyboard request.'))
      // An empty first frame opens the channel without shell access.
      settings.on('open', () => settings?.send('{}'))
      settings.on('message', (data) => {
        const message = parseMessage(data.toString())
        if (message.ready === true) {
          settings?.send(JSON.stringify({ id: 1, ui }))
        } else if (message.id === 1) {
          if (typeof message.error === 'string') {
            fail(message.error)
          } else {
            finish(() => resolve(message))
          }
        }
      })
    })
  })
}

function parseMessage(text: string): Record<string, unknown> {
  try {
    return asRecord(JSON.parse(text))
  } catch {
    return {}
  }
}
