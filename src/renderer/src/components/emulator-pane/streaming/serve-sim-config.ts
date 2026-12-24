import { z } from 'zod'
import { RotateOrientation } from '../../../../../shared/rpc-contract/emulator/emulator-params'

const CONFIG_TAG = 0x82
const screenConfig = z.object({
  width: z.number().positive(),
  height: z.number().positive(),
  orientation: RotateOrientation,
  hingeDegrees: z.number().min(0).max(180).optional(),
  duoViewOrientation: RotateOrientation.optional()
})

export type ServeSimConfig = z.infer<typeof screenConfig>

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
