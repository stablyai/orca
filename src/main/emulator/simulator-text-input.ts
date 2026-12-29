import { createHmac, randomBytes } from 'node:crypto'
import { runProcess } from '@orca/process-host'
import { isSimulatorClipboardSyncOn } from './simulator-host-clipboard'
import {
  buildServeSimKeyboardFramesForCode,
  encodeServeSimKeyboardFrame,
  type ServeSimKeyboardFrame
} from '../../shared/emulator/emulator-keyboard-frame'
import {
  unknownEmulatorKeyMessage,
  type EmulatorKeyName
} from '../../shared/emulator/emulator-key-name'
import { runKeyedSerializedOperation } from '../../shared/concurrency/keyed-serialized-operations'
import { psLocaleEnvironment } from '../../shared/process-observation/tables/ps-locale-environment'
import { EmulatorError } from './emulator-errors'
import { sendServeSimFrameSequence } from './emulator-gesture-sender'
import { sensitiveInputBlockedWhileTyping, sensitiveTypingFailure } from './sensitive-text-input'
import { isDeviceHubInputActive } from './simulator-device-hub-input'
import { planEmulatorTextInput, type EmulatorTextInputPlan } from './emulator-text-input-plan'

const PASTEBOARD_TIMEOUT_MS = 15_000
const DEVICECTL_FLAGS = ['--timeout', '10', '--quiet']

type PasteboardRoute = 'devicectl' | 'simctl'

function pasteboardCommand(route: PasteboardRoute, verb: 'copy' | 'paste', udid: string): string[] {
  return route === 'devicectl'
    ? ['devicectl', 'device', 'pasteboard', verb, '--device', udid, ...DEVICECTL_FLAGS]
    : ['simctl', verb === 'copy' ? 'pbcopy' : 'pbpaste', udid]
}

// Xcode 26 and older have no devicectl pasteboard for simulators, so a route that worked goes first.
let pasteboardRoutes: PasteboardRoute[] = ['devicectl', 'simctl']

function runPasteboard(
  route: PasteboardRoute,
  verb: 'copy' | 'paste',
  udid: string,
  input?: string
) {
  return runProcess({
    program: 'xcrun',
    args: pasteboardCommand(route, verb, udid),
    input,
    timeoutMs: PASTEBOARD_TIMEOUT_MS,
    // Dock launches have no locale, and simctl pbcopy then decodes stdin as Mac Roman.
    env: psLocaleEnvironment()
  })
}

// Texts Orca pasted that the guest may still hold, kept as keyed hashes so a short secret cannot be guessed back.
const MAX_STAGED_TEXTS = 4
const stagedTextHashesByDevice = new Map<string, string[]>()
// Past the cap the oldest staged text may still be on the guest, so nothing syncs until a paste is confirmed.
const untrackedDevices = new Set<string>()
// Devices whose last paste was read back, so no earlier copy can still reach the guest.
const confirmedDevices = new Set<string>()
// Bumped as each paste starts, so a read that overlaps any paste is treated as Orca's.
const stagingGenerationByDevice = new Map<string, number>()

const STAGED_TEXT_KEY = randomBytes(32)

function textHash(text: string): string {
  return createHmac('sha256', STAGED_TEXT_KEY).update(text).digest('hex')
}

function stagedTextHashes(udid: string): string[] {
  return stagedTextHashesByDevice.get(udid) ?? []
}

function setStagedTextHashes(udid: string, hashes: string[]): void {
  if (hashes.length > MAX_STAGED_TEXTS) {
    untrackedDevices.add(udid)
  }
  if (hashes.length === 0) {
    stagedTextHashesByDevice.delete(udid)
  } else {
    stagedTextHashesByDevice.set(udid, hashes.slice(-MAX_STAGED_TEXTS))
  }
}

/** Call before reading the pasteboard; the check is true for text Orca staged to paste, not a person's copy. */
export function orcaStagedSimulatorTextCheck(udid: string): (text: string) => boolean {
  const stagedAtRead = stagedTextHashes(udid)
  const untrackedAtRead = untrackedDevices.has(udid)
  const confirmedAtRead = confirmedDevices.has(udid)
  const generationAtRead = stagingGenerationByDevice.get(udid) ?? 0
  return (text) => {
    const hash = textHash(text)
    const staged =
      (stagingGenerationByDevice.get(udid) ?? 0) !== generationAtRead ||
      untrackedAtRead ||
      untrackedDevices.has(udid) ||
      stagedAtRead.includes(hash) ||
      stagedTextHashes(udid).includes(hash)
    // Another text replaced the staged one, so the person copying that one again is a real copy.
    if (!staged && confirmedAtRead) {
      setStagedTextHashes(udid, [])
    }
    return staged
  }
}

/** The guest pasteboard's text, or null when no route could read it. */
export async function readSimulatorPasteboard(udid: string): Promise<string | null> {
  for (const route of pasteboardRoutes) {
    const result = await runPasteboard(route, 'paste', udid)
    if (result.code === 0) {
      pasteboardRoutes = [route, ...pasteboardRoutes.filter((other) => other !== route)]
      // A cut-off copy would put text on the host that the person never copied.
      return result.stdoutTruncated ? null : result.stdout
    }
  }
  return null
}

function startStaging(udid: string): void {
  stagingGenerationByDevice.set(udid, (stagingGenerationByDevice.get(udid) ?? 0) + 1)
  confirmedDevices.delete(udid)
}

function confirmStaged(udid: string, text: string): void {
  untrackedDevices.delete(udid)
  setStagedTextHashes(udid, [textHash(text)])
  confirmedDevices.add(udid)
}

/** Runs a command that pastes its own text, such as `serve-sim paste`, without a watcher taking that for a copy. */
export function runSimulatorPasteCommand<T>(udid: string, run: () => Promise<T>): Promise<T> {
  if (!isSimulatorClipboardSyncOn()) {
    return run()
  }
  return runKeyedSerializedOperation(pendingInputByDevice, udid, async () => {
    startStaging(udid)
    // Its text can come from arguments, stdin or a file, so nothing syncs until the guest is read.
    untrackedDevices.add(udid)
    try {
      return await run()
    } finally {
      const pasted = await readSimulatorPasteboard(udid).catch(() => null)
      if (pasted !== null) {
        confirmStaged(udid, pasted)
      }
    }
  })
}

/** Exit 0 is not proof: simctl pbcopy can leave the guest pasteboard stale, so success needs a matching read-back. */
async function stageSimulatorPasteboard(udid: string, text: string): Promise<void> {
  startStaging(udid)
  const previousStaged = stagedTextHashes(udid)
  const wasUntracked = untrackedDevices.has(udid)
  const hash = textHash(text)
  // Set before the copy: the watcher can see the change before the command exits.
  setStagedTextHashes(udid, [...previousStaged.filter((other) => other !== hash), hash])
  let copied = false
  for (const route of pasteboardRoutes) {
    const run = (verb: 'copy' | 'paste', input?: string) => runPasteboard(route, verb, udid, input)
    if ((await run('copy', text)).code !== 0) {
      continue
    }
    copied = true
    const readBack = await run('paste')
    if (readBack.code === 0 && readBack.stdout === text) {
      pasteboardRoutes = [route, ...pasteboardRoutes.filter((other) => other !== route)]
      confirmStaged(udid, text)
      return
    }
  }
  // Unconfirmed, either text may be on the guest, so both stay; with no copy run, only the earlier one.
  if (!copied) {
    setStagedTextHashes(udid, previousStaged)
    if (!wasUntracked) {
      untrackedDevices.delete(udid)
    }
  }
  throw new EmulatorError(
    'emulator_error',
    'Could not put the text on the simulator pasteboard; neither devicectl nor simctl read it back.'
  )
}

async function pasteSimulatorText(
  udid: string,
  wsUrl: string,
  plan: Extract<EmulatorTextInputPlan, { kind: 'paste' }>,
  pasteKeyCode: string
): Promise<void> {
  const frames: ServeSimKeyboardFrame[] = []
  if (plan.text) {
    await stageSimulatorPasteboard(udid, plan.text)
    frames.push(...(buildServeSimKeyboardFramesForCode(pasteKeyCode, { meta: true }) ?? []))
  }
  for (let index = 0; index < plan.enterCount; index += 1) {
    frames.push(...(buildServeSimKeyboardFramesForCode('Enter') ?? []))
  }
  if (frames.length > 0) {
    await sendServeSimFrameSequence(wsUrl, frames.map(encodeServeSimKeyboardFrame))
  }
}

type SimulatorTextInput = {
  udid: string
  text: string
  paste: boolean
  sensitive?: boolean
  wsUrl: string | null
  /** Must resolve false when the layout cannot be read: it could be anything. */
  usHardwareKeyboard: () => Promise<boolean>
  typeKeys: () => Promise<unknown>
  pasteKeyCode: () => Promise<string>
}

// The guest has one pasteboard, so a second paste must not restage it before the first Cmd+V lands.
const pendingInputByDevice = new Map<string, Promise<void>>()

export function typeSimulatorText(input: SimulatorTextInput): Promise<void> {
  return runKeyedSerializedOperation(pendingInputByDevice, input.udid, () =>
    typeSimulatorTextNow(input)
  )
}

async function typeSimulatorTextNow(input: SimulatorTextInput): Promise<void> {
  const plan = planEmulatorTextInput(input.text, {
    paste: input.paste,
    usKeys: input.paste ? false : await input.usHardwareKeyboard()
  })
  if (plan.kind === 'keys') {
    await input.typeKeys().catch((error: unknown) => {
      throw input.sensitive ? sensitiveTypingFailure(error) : error
    })
    // Device Hub can take over while the keys are being sent.
    if (input.sensitive && (await isDeviceHubInputActive(input.udid))) {
      throw sensitiveInputBlockedWhileTyping()
    }
    return
  }
  if (input.sensitive) {
    throw new EmulatorError(
      'emulator_unsupported',
      'Nothing was typed: this text needs the simulator pasteboard, which other apps can read. Text from --text-stdin must be US keyboard characters, on a simulator whose hardware keyboard is U.S.'
    )
  }
  if (!input.wsUrl) {
    throw new EmulatorError('emulator_no_active', 'No active emulator stream for text input')
  }
  await pasteSimulatorText(input.udid, input.wsUrl, plan, await input.pasteKeyCode())
}

export function pressSimulatorKey(
  udid: string,
  key: EmulatorKeyName,
  wsUrl: string | null
): Promise<void> {
  return runKeyedSerializedOperation(pendingInputByDevice, udid, async () => {
    if (!wsUrl) {
      throw new EmulatorError('emulator_no_active', 'No active emulator stream for key input')
    }
    const frames = buildServeSimKeyboardFramesForCode(key)
    if (!frames) {
      throw new EmulatorError('emulator_error', unknownEmulatorKeyMessage(key))
    }
    await sendServeSimFrameSequence(wsUrl, frames.map(encodeServeSimKeyboardFrame))
  })
}
