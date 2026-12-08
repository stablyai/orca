import { expect, it } from 'vitest'
import { z } from 'zod'
import { isJournalOpenUnionFallback } from '../../../../shared/agent-session/journal/agent-session-journal-open-union'
import { AgentJournalKnownSchemas } from '../../../../shared/agent-session/journal/agent-session-journal-schemas'
import { storedItemBody, storedMessageBody } from './journal-storage-schema'

type Shape = string | Record<string, unknown>

/** The Rust reader's copy of a zod schema: keys, tags, and the leaf checks admission needs. */
function shape(schema: z.core.$ZodType): Shape {
  if (schema instanceof z.ZodOptional) {
    return shape(schema.unwrap())
  }
  if (schema instanceof z.ZodNullable) {
    return { z: shape(schema.unwrap()) }
  }
  if (schema instanceof z.ZodObject) {
    const fields = Object.entries<z.core.$ZodType>(schema.shape)
    return {
      o: Object.fromEntries(fields.map(([key, value]) => [key, shape(value)])),
      r: fields.filter(([, value]) => !z.safeParse(value, undefined).success).map(([key]) => key)
    }
  }
  if (schema instanceof z.ZodArray) {
    return { a: shape(schema.element) }
  }
  if (schema instanceof z.ZodUnion) {
    return unionShape(schema)
  }
  if (schema instanceof z.ZodLiteral) {
    return { l: [...schema.values] }
  }
  if (schema instanceof z.ZodEnum) {
    return { l: schema.options }
  }
  const accepts = (value: unknown) => z.safeParse(schema, value).success
  if (schema instanceof z.ZodString) {
    return !accepts(' ') ? 'w' : accepts('') ? 's' : 'S'
  }
  if (schema instanceof z.ZodNumber) {
    return !accepts(1.5) ? 'i' : accepts(-1) ? 'n' : 'N'
  }
  return schema instanceof z.ZodBoolean ? 'b' : '_'
}

function unionShape(schema: z.ZodUnion): Shape {
  const options = schema.options.filter((option) => !isJournalOpenUnionFallback(option))
  const [known] = options
  if (known && options.length === 1 && schema.options.length === 2) {
    const inner = shape(known)
    return typeof inner === 'string' ? inner : { ...inner, open: true }
  }
  if (schema instanceof z.ZodDiscriminatedUnion) {
    const tag = schema.def.discriminator
    const arms = options.flatMap((option) =>
      option instanceof z.ZodObject && option.shape[tag] instanceof z.ZodLiteral
        ? [[String([...option.shape[tag].values][0]), shape(option)]]
        : []
    )
    return { u: tag, arms: Object.fromEntries(arms) }
  }
  // A plain union's object arms are merged: only their key sets matter to storage.
  const objects = options.map(shape).flatMap((arm) => (typeof arm === 'object' ? [arm.o] : []))
  return objects.length ? { o: Object.assign({}, ...objects), r: [] } : '_'
}

it('keeps the native reader body shapes equal to the Node schemas', async () => {
  const shapes = {
    admit: shape(AgentJournalKnownSchemas.bodies[0]),
    storage: shape(storedMessageBody),
    item: shape(storedItemBody)
  }
  await expect(`${JSON.stringify(shapes)}\n`).toMatchFileSnapshot(
    '../../../../../native/orca-journal-reader/src/stored-message-body.shape'
  )
})
