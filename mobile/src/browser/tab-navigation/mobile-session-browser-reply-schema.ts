import * as z from 'zod'
import { salvagedOptional, salvagingArray } from '../../../../src/shared/validation/zod-salvage'

// Require the reply object; browserPageId is only a guarded optional focus hint.
export const browserTabCreatedSchema = z.looseObject({
  browserPageId: salvagedOptional('browserPageId', z.string())
})

// The phone only names and offers profiles, so it reads id and label and keeps the rest of a row.
export const browserProfileListSchema = z
  .looseObject({
    profiles: salvagingArray(z.looseObject({ id: z.string(), label: z.string() }))
  })
  .transform(({ profiles }) => profiles.map(({ id, label }) => ({ id, label })))

// The host refuses a file: page from a phone, so only a web page counts; any other reply means a blank tab.
export const browserHomePageSchema = z
  .looseObject({
    ui: salvagedOptional(
      'ui',
      z
        .looseObject({
          browserDefaultUrl: salvagedOptional('browserDefaultUrl', z.string().nullable())
        })
        .nullable()
    )
  })
  .nullish()
  .transform((reply) => {
    const url = reply?.ui?.browserDefaultUrl
    return url && /^https?:\/\//i.test(url) ? url : null
  })
