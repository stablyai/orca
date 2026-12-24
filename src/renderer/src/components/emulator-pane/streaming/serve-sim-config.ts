import { z } from 'zod'
import { RotateOrientation } from '../../../../../shared/rpc-contract/emulator/emulator-params'

const CONFIG_TAG = 0x82
const screenConfig = z.object({
  orientation: RotateOrientation,
  hingeDegrees: z.number().min(0).max(180).optional().catch(undefined),
  duoViewOrientation: RotateOrientation.optional().catch(undefined)
})

export type ServeSimConfig = z.infer<typeof screenConfig>

export type DuoState = ServeSimConfig & { wsUrl: string; hingeDegrees: number }

export function decodeServeSimConfig(data: unknown): ServeSimConfig | undefined {
  if (!(data instanceof ArrayBuffer) || new Uint8Array(data)[0] !== CONFIG_TAG) {
    return undefined
  }
  try {
    const config = screenConfig.safeParse(
      JSON.parse(new TextDecoder().decode(new Uint8Array(data, 1)))
    )
    return config.success ? config.data : undefined
  } catch {
    return undefined
  }
}
