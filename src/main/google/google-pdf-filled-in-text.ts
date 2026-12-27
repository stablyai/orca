// What someone filled in or typed on a PDF page. PDFs keep it apart from the page's own text.
import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'

const AnnotationSchema = lazyZodSchema(() =>
  z.object({
    subtype: z.string(),
    hidden: z.boolean().optional(),
    noView: z.boolean().optional(),
    contentsObj: z.object({ str: z.string() }).optional().catch(undefined),
    fieldName: z.string().optional().catch(undefined),
    alternativeText: z.string().optional().catch(undefined),
    fieldValue: z
      .union([z.string(), z.array(z.string())])
      .optional()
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
type Annotation = z.infer<typeof AnnotationSchema>

// Indented, so a line someone typed can't pass for another field.
const typed = (text: string): string => text.trim().replace(/\r\n?|\n/g, '\n  ')

function fieldText(field: Annotation): string {
  const { fieldValue, options } = field
  const values = (Array.isArray(fieldValue) ? fieldValue : [fieldValue ?? '']).filter(Boolean)
  if (field.checkBox) {
    return values.length > 0 && values[0] !== 'Off' ? 'checked' : ''
  }
  if (field.radioButton && field.buttonValue !== values[0]) {
    return ''
  }
  if (field.password && values.length > 0) {
    return '(password, not shown)'
  }
  return values
    .map((value) =>
      typed(options?.find((option) => option.exportValue === value)?.displayValue ?? value)
    )
    .join(', ')
}

/** The page's filled-in form fields and typed notes, one per line; empty when there are none. */
export function filledInText(annotations: readonly unknown[]): string {
  const lines = new Set<string>()
  for (const entry of annotations) {
    const { data } = AnnotationSchema.safeParse(entry)
    if (!data || data.hidden || data.noView) {
      continue
    }
    if (data.subtype === 'FreeText') {
      lines.add(typed(data.contentsObj?.str ?? ''))
    } else if (data.subtype === 'Widget') {
      const text = fieldText(data)
      const name = data.alternativeText?.trim() || data.fieldName
      lines.add(text && name ? `${name}: ${text}` : text)
    }
  }
  lines.delete('')
  return lines.size > 0 ? `[Filled in on this page]\n${[...lines].join('\n')}` : ''
}
