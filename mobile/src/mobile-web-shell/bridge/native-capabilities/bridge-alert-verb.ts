import * as z from 'zod'

/** The phone's own alert. react-native-web's is a no-op, so without this a page's alerts never show. */
export const BRIDGE_ALERT_VERB = 'native.alert.show'

export const alertParamsSchema = z.strictObject({
  title: z.string().max(500),
  message: z.string().max(4000).optional(),
  buttons: z
    .array(
      z.strictObject({
        text: z.string().max(200).optional(),
        style: z.enum(['default', 'cancel', 'destructive']).optional()
      })
    )
    .max(3)
    .optional()
})
export type BridgeAlertParams = z.infer<typeof alertParamsSchema>

/** The button pressed; null when the alert was dismissed without one. */
export const alertResultSchema = z.strictObject({
  pressed: z.number().int().nonnegative().nullable()
})
