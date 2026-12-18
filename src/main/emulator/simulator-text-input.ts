import { createHash } from 'node:crypto'
import { runProcess } from '@orca/process-host'
import {
  buildServeSimKeyboardFramesForCode,
  encodeServeSimKeyboardFrame,
  type ServeSimKeyboardFrame
} from '../../shared/emulator/emulator-keyboard-frame'
import { runKeyedSerializedOperation } from '../../shared/concurrency/keyed-serialized-operations'
import { psLocaleEnvironment } from '../../shared/process-observation/tables/ps-locale-environment'
import { EmulatorError } from './emulator-errors'
import { sendServeSimFrameSequence } from './emulator-gesture-sender'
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

// Texts Orca pasted that the guest pasteboard may still hold: until a paste is confirmed, the earlier
// text may remain. No clock, since staging and the watcher's read can each take up to
// PASTEBOARD_TIMEOUT_MS. Hashes, so pasted secrets do not stay in memory. Copying one of these texts
// on the device is not synced.
const MAX_STAGED_TEXTS = 4
const stagedTextHashesByDevice = new Map<string, string[]>()
// Past the cap the oldest staged text may still be on the guest, so nothing syncs until a paste is confirmed.
const untrackedDevices = new Set<string>()

function textHash(text: string): string {
  return createHash('sha256').update(text).digest('hex')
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

/**
 * Call before reading the pasteboard. The returned check is true for text Orca put there to paste
 * it, which is no copy of the person's: text staged when the read began, or staged since.
 */
export function orcaStagedSimulatorTextCheck(udid: string): (text: string) => boolean {
  const stagedAtRead = stagedTextHashes(udid)
  const untrackedAtRead = untrackedDevices.has(udid)
  return (text) => {
    const hash = textHash(text)
    return (
      untrackedAtRead ||
      untrackedDevices.has(udid) ||
      stagedAtRead.includes(hash) ||
      stagedTextHashes(udid).includes(hash)
    )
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

/** Exit 0 is not proof: simctl pbcopy can leave the guest pasteboard stale, so success needs a matching read-back. */
async function stageSimulatorPasteboard(udid: string, text: string): Promise<void> {
  const previousStaged = stagedTextHashes(udid)
  const wasUntracked = untrackedDevices.has(udid)
  const hash = textHash(text)
  // Set before the copy, since the watcher can see its change before the command exits. Until the
  // read-back confirms it, the guest may hold this text or still the earlier one.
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
      untrackedDevices.delete(udid)
      setStagedTextHashes(udid, [hash])
      return
    }
  }
  // No copy ran, so the pasteboard still holds the earlier text; a later copy of this text is the
  // person's. After an unconfirmed copy, either text may be there, so both stay.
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
    await input.typeKeys()
    return
  }
  if (!input.wsUrl) {
    throw new EmulatorError('emulator_no_active', 'No active emulator stream for text input')
  }
  await pasteSimulatorText(input.udid, input.wsUrl, plan, await input.pasteKeyCode())
}
