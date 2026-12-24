import { runProcess } from '@orca/process-host'
import type { z } from 'zod'
import type { RotateOrientation } from '../../shared/rpc-contract/emulator/emulator-params'
import { sendServeSimFrameSequence } from './emulator-gesture-sender'

type SimulatorOrientation = z.infer<typeof RotateOrientation>

const ORIENTATION_KEY = 'com.apple.backboardd.rawOrientation'
const ROTATE_MESSAGE_TAG = 0x07

// UIDeviceOrientation values under serve-sim's names; 0 means never turned since boot.
const TURNED_ORIENTATIONS: Readonly<Record<string, SimulatorOrientation>> = {
  '2': 'portrait_upside_down',
  '3': 'landscape_right',
  '4': 'landscape_left'
}

/** The way the simulator was last turned, kept by iOS itself; null when upright or unknown. */
async function readTurnedSimulatorOrientation(udid: string): Promise<SimulatorOrientation | null> {
  const result = await runProcess({
    program: 'xcrun',
    args: ['simctl', 'spawn', udid, 'notifyutil', '-g', ORIENTATION_KEY],
    timeoutMs: 5_000
  })
  const state = result.code === 0 ? /\s(\d+)\s*$/.exec(result.stdout)?.[1] : undefined
  return state ? (TURNED_ORIENTATIONS[state] ?? null) : null
}

/** A new serve-sim helper assumes portrait; repeating the simulator's own orientation corrects it and moves nothing. */
export async function syncServeSimOrientation(udid: string, wsUrl: string): Promise<void> {
  const orientation = await readTurnedSimulatorOrientation(udid)
  if (orientation) {
    const payload = Buffer.from(JSON.stringify({ orientation }))
    await sendServeSimFrameSequence(wsUrl, [
      Buffer.concat([Buffer.of(ROTATE_MESSAGE_TAG), payload])
    ])
  }
}
