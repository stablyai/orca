// Form answers and text typed onto a PDF page are stored separately from the page's own text.
import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'

const FormFieldSchema = lazyZodSchema(() =>
  z.object({
    subtype: z.literal('Widget'),
    hidden: z.boolean().optional(),
    fieldName: z.string().optional().catch(undefined),
    alternativeText: z.string().optional().catch(undefined),
    fieldValue: z
      .union([z.string(), z.array(z.string())])
      .nullish()
      .catch(undefined),
    buttonValue: z.string().optional().catch(undefined),
    checkBox: z.boolean().optional(),
    radioButton: z.boolean().optional(),
    password: z.boolean().optional(),
    options: z
      .array(z.object({ exportValue: z.string(), displayValue: z.string() }))
      .optional()
      .catch(undefined)
  })
)
type FormField = z.infer<typeof FormFieldSchema>

const AnnotationSchema = lazyZodSchema(() =>
  z.discriminatedUnion('subtype', [
    FormFieldSchema,
    z.object({
      subtype: z.literal('FreeText'),
      annotationFlags: z.number(),
      rect: z.tuple([z.number(), z.number(), z.number(), z.number()]),
      oc: z.unknown().optional(),
      // PDF.js reads the appearance when present. The saved Contents can be stale.
      textContent: z.array(z.string())
    })
  ])
)

// PDF.js filters NoView for display, but still returns Hidden annotations.
const HIDDEN = 0x02

// Indented, so a line someone typed can't pass for another field.
const typed = (text: string): string => text.trim().replace(/\r\n?|\n/g, '\n  ')

function fieldText({ fieldValue, options, ...field }: FormField): string {
  const values = (Array.isArray(fieldValue) ? fieldValue : [fieldValue ?? '']).filter(Boolean)
  if (
    field.password ||
    (field.checkBox && values[0] === 'Off') ||
    (field.radioButton && field.buttonValue !== values[0])
  ) {
    return ''
  }
  return values
    .map((value) =>
      typed(options?.find((option) => option.exportValue === value)?.displayValue ?? value)
    )
    .join(', ')
}

/** Keep unlabelled text separate from the form's named fields. */
export async function filledInText(
  annotations: readonly unknown[],
  view: readonly number[],
  isLayerVisible: (group: unknown) => Promise<boolean>
): Promise<string> {
  // One field can be drawn twice; two fields with the same label and answer are both kept.
  const lines = new Map<string, string>()
  const notes: string[] = []
  for (const entry of annotations) {
    const { data } = AnnotationSchema.safeParse(entry)
    if (!data) {
      continue
    }
    if (data.subtype === 'FreeText') {
      const [left, bottom, right, top] = data.rect
      if (
        data.annotationFlags & HIDDEN ||
        Math.max(left, view[0]) >= Math.min(right, view[2]) ||
        Math.max(bottom, view[1]) >= Math.min(top, view[3]) ||
        (data.oc && !(await isLayerVisible(data.oc).catch(() => false)))
      ) {
        continue
      }
      const text = typed(data.textContent.join('\n'))
      if (text) {
        notes.push(text)
      }
      continue
    }
    if (data.hidden) {
      continue
    }
    const text = fieldText(data)
    const name = data.alternativeText?.trim() || data.fieldName
    if (text && name) {
      lines.set(`${data.fieldName}\n${name}: ${text}`, `${name}: ${text}`)
    }
  }
  return [[...lines.values()].join('\n'), notes.join('\n')].filter(Boolean).join('\n\n')
}
