// What someone filled in on a PDF page's form. PDFs keep it apart from the page's own text.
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

/** The page's filled-in form fields as `name: value` lines; empty when there are none. */
export function filledInText(annotations: readonly unknown[]): string {
  // One field can be drawn twice; two fields with the same label and answer are both kept.
  const lines = new Map<string, string>()
  for (const entry of annotations) {
    const { data } = FormFieldSchema.safeParse(entry)
    if (!data || data.hidden) {
      continue
    }
    const text = fieldText(data)
    const name = data.alternativeText?.trim() || data.fieldName
    if (text && name) {
      lines.set(`${data.fieldName}\n${name}: ${text}`, `${name}: ${text}`)
    }
  }
  return [...lines.values()].join('\n')
}
